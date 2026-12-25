import type { SqlDatabase } from '../../ports';
import {
  countDiagnostic,
  logEvent,
  reportWriteFailure,
  saveCounters,
  type Correlation,
} from './health';
import { errorCode } from './redact';

type Database = Pick<SqlDatabase, 'prepare'>;

interface AuditWrite {
  area: string;
  sql: string;
  params: readonly unknown[];
  database: () => Database;
  correlation?: Correlation;
}

interface QueuedWrite extends AuditWrite {
  attempts: number;
}

const maxQueued = 256;
const maxAttempts = 6;
const delays = [250, 1000, 5000, 15_000, 60_000];

export class AuditWriter {
  private readonly queue: QueuedWrite[] = [];
  private timer: NodeJS.Timeout | undefined;

  write(entry: AuditWrite): boolean {
    if (this.queue.length) {
      this.retry();
      if (this.queue.length) {
        this.enqueue({ ...entry, attempts: 0 });
        return false;
      }
    }
    try {
      this.run(entry);
      return true;
    } catch (error) {
      return this.reject({ ...entry, attempts: 1 }, error);
    }
  }

  get pending(): number {
    return this.queue.length;
  }

  flush(): number {
    this.retry();
    return this.queue.length;
  }

  close(): void {
    this.retry();
    clearTimeout(this.timer);
    this.timer = undefined;
    for (const entry of this.queue.splice(0)) this.drop(entry, 'SHUTDOWN');
  }

  private run(entry: AuditWrite) {
    const db = entry.database();
    db.prepare(entry.sql).run(...entry.params);
    saveCounters(db);
  }

  private reject(entry: QueuedWrite, error: unknown): boolean {
    const code = errorCode(error);
    if (code === 'SQLITE_CONSTRAINT_FOREIGNKEY') {
      logEvent('info', 'storage', 'owner-removed', {
        ...entry.correlation,
        data: { area: entry.area },
      });
      return false;
    }
    reportWriteFailure(entry.area, error, entry.correlation);
    if (code.startsWith('SQLITE_CONSTRAINT') || code === 'SQLITE_MISMATCH') this.drop(entry, code);
    else this.enqueue(entry);
    return false;
  }

  private enqueue(entry: QueuedWrite) {
    this.queue.push(entry);
    if (this.queue.length > maxQueued) this.drop(this.queue.shift()!, 'QUEUE_FULL');
    this.schedule(entry.attempts);
  }

  private retry(scheduled = false) {
    while (this.queue.length) {
      const entry = this.queue[0]!;
      try {
        this.run(entry);
        this.queue.shift();
      } catch (error) {
        const code = errorCode(error);
        if (scheduled) entry.attempts++;
        if (code.startsWith('SQLITE_CONSTRAINT') || entry.attempts >= maxAttempts) {
          this.queue.shift();
          if (code !== 'SQLITE_CONSTRAINT_FOREIGNKEY') this.drop(entry, code);
          continue;
        }
        this.schedule(entry.attempts);
        return;
      }
    }
  }

  private schedule(attempts: number) {
    if (this.timer) return;
    this.timer = setTimeout(
      () => {
        this.timer = undefined;
        this.retry(true);
      },
      delays[Math.min(attempts, delays.length) - 1] ?? delays[0],
    );
    this.timer.unref();
  }

  private drop(entry: QueuedWrite, code: string) {
    countDiagnostic('dropped', entry.area, 1, code);
    logEvent('error', 'storage', 'record-dropped', {
      ...entry.correlation,
      data: { area: entry.area, code, attempts: entry.attempts },
    });
  }
}

export const auditWriter = new AuditWriter();
