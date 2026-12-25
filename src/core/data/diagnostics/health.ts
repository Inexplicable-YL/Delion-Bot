import type { SqlDatabase } from '../../ports';
import type { LocalLog, LogFields, LogLevel } from './log';
import { errorCode } from './redact';

export type CounterKind = 'write-failure' | 'dropped' | 'truncated' | 'corrupt' | 'repaired';

export interface Counter {
  kind: CounterKind;
  area: string;
  count: number;
  lastAt: string;
  lastCode: string | null;
}

type Database = Pick<SqlDatabase, 'prepare'>;

export interface Correlation {
  sessionId?: string;
  turnId?: string;
  traceId?: string;
}

const pending = new Map<string, Counter>();
const session = new Map<string, Counter>();
let log: LocalLog | undefined;

export function installLocalLog(next: LocalLog | undefined): void {
  log = next;
}

export function localLog(): LocalLog | undefined {
  return log;
}

export function logEvent(
  level: LogLevel,
  area: string,
  event: string,
  fields: LogFields = {},
): void {
  if (log) log.write(level, area, event, fields);
  else if (level === 'error' || level === 'fatal')
    console.error(`[${area}] ${event}`, errorCode(fields.error ?? fields.data));
}

function add(target: Map<string, Counter>, next: Counter) {
  const key = `${next.kind}\0${next.area}`;
  const known = target.get(key);
  if (!known) {
    target.set(key, { ...next });
    return;
  }
  known.count += next.count;
  known.lastAt = next.lastAt;
  known.lastCode = next.lastCode ?? known.lastCode;
}

export function countDiagnostic(kind: CounterKind, area: string, amount = 1, code?: string): void {
  if (amount <= 0) return;
  const next: Counter = {
    kind,
    area,
    count: amount,
    lastAt: new Date().toISOString(),
    lastCode: code ?? null,
  };
  add(pending, next);
  add(session, next);
}

export function reportWriteFailure(
  area: string,
  error: unknown,
  correlation: Correlation = {},
): void {
  const code = errorCode(error);
  countDiagnostic('write-failure', area, 1, code);
  logEvent('error', 'storage', 'write-failed', { ...correlation, data: { area, code } });
}

export function saveCounters(db: Database): boolean {
  if (!pending.size) return true;
  try {
    const upsert = db.prepare(
      `INSERT INTO diagnostic_counters (kind, area, count, last_at, last_code)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(kind, area) DO UPDATE SET
         count = count + excluded.count,
         last_at = excluded.last_at,
         last_code = COALESCE(excluded.last_code, last_code)`,
    );
    for (const [key, item] of pending) {
      upsert.run(item.kind, item.area, item.count, item.lastAt, item.lastCode);
      pending.delete(key);
    }
    return true;
  } catch {
    return false;
  }
}

export function counters(db: Database): { total: Counter[]; session: Counter[] } {
  const total = new Map<string, Counter>();
  if (!saveCounters(db)) for (const item of pending.values()) add(total, item);
  const rows = db
    .prepare(
      `SELECT kind, area, count, last_at AS lastAt, last_code AS lastCode
       FROM diagnostic_counters ORDER BY kind, area`,
    )
    .all() as Counter[];
  for (const row of rows) add(total, row);
  return { total: [...total.values()], session: [...session.values()] };
}

export function resetCounters(db: Database): void {
  db.prepare('DELETE FROM diagnostic_counters').run();
  pending.clear();
  session.clear();
}
