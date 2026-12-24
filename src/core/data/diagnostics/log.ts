import {
  appendFileSync,
  closeSync,
  fstatSync,
  fsyncSync,
  openSync,
  readSync,
  unlinkSync,
} from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { clip, errorCode, Redactor } from './redact';
import { ensurePrivateDirectory, fileSize, storedFiles } from './paths';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'fatal';

export interface LogFields {
  message?: string;
  error?: unknown;
  sessionId?: string;
  turnId?: string;
  traceId?: string;
  process?: 'main' | 'renderer' | 'child';
  data?: Record<string, unknown>;
}

export interface LogRecord {
  at: string;
  run: string;
  seq: number;
  pid: number;
  process: 'main' | 'renderer' | 'child';
  level: LogLevel;
  area: string;
  event: string;
  message?: string;
  error?: Record<string, unknown>;
  sessionId?: string;
  turnId?: string;
  traceId?: string;
  data?: unknown;
  truncated?: true;
  suppressed?: number;
}

export interface LogLimits {
  fileBytes: number;
  totalBytes: number;
  retentionDays: number;
  lineBytes: number;
  queueLines: number;
  burst: number;
  burstWindowMs: number;
  flushMs: number;
}

export const defaultLogLimits: LogLimits = {
  fileBytes: 4 * 1024 * 1024,
  totalBytes: 64 * 1024 * 1024,
  retentionDays: 7,
  lineBytes: 16 * 1024,
  queueLines: 512,
  burst: 40,
  burstWindowMs: 10_000,
  flushMs: 250,
};

export interface LogHealth {
  written: number;
  failures: number;
  dropped: number;
  suppressed: number;
  truncated: number;
  pending: number;
  lastFailure?: { at: number; code: string };
}

export interface SweepResult {
  removed: number;
  bytes: number;
  failed: number;
}

interface LogOptions {
  directory: string;
  run?: string;
  limits?: Partial<LogLimits>;
  redactor?: Redactor;
  now?: () => number;
  append?: (path: string, data: string) => void;
  report?: (kind: 'write-failure' | 'dropped' | 'truncated', amount: number, code?: string) => void;
}

const DAY = 24 * 60 * 60 * 1000;
const filePattern = /^nisyro-(\d{4})(\d{2})(\d{2})(\d{2})-(\d{3})\.jsonl$/;
const levels: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3, fatal: 4 };

export const isLogFile = (name: string) => filePattern.test(name);

function hourKey(now: number) {
  return new Date(now).toISOString().slice(0, 13).replace(/[-T]/g, '');
}

function hourOf(name: string): number | undefined {
  const match = filePattern.exec(name);
  if (!match) return undefined;
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]));
}

function endsWithNewline(path: string, bytes: number): boolean {
  if (!bytes) return true;
  const fd = openSync(path, 'r');
  try {
    const last = Buffer.alloc(1);
    readSync(fd, last, 0, 1, bytes - 1);
    return last[0] === 0x0a;
  } finally {
    closeSync(fd);
  }
}

export class LocalLog {
  readonly directory: string;
  readonly run: string;
  private limits: LogLimits;
  private readonly redactor: Redactor;
  private readonly now: () => number;
  private readonly append: (path: string, data: string) => void;
  private readonly report: NonNullable<LogOptions['report']>;
  private readonly queue: string[] = [];
  private readonly recentRecords: LogRecord[] = [];
  private readonly bursts = new Map<string, { since: number; count: number; suppressed: number }>();
  private file: { path: string; hour: string; index: number; bytes: number } | undefined;
  private timer: NodeJS.Timeout | undefined;
  private retryAt = 0;
  private backoff = 1000;
  private sequence = 0;
  private closed = false;
  private readonly stats: Omit<LogHealth, 'pending'> = {
    written: 0,
    failures: 0,
    dropped: 0,
    suppressed: 0,
    truncated: 0,
  };

  constructor(options: LogOptions) {
    this.directory = options.directory;
    this.run = options.run ?? randomUUID();
    this.limits = { ...defaultLogLimits, ...options.limits };
    this.redactor = options.redactor ?? new Redactor();
    this.now = options.now ?? Date.now;
    this.report = options.report ?? (() => undefined);
    this.append =
      options.append ?? ((path, data) => appendFileSync(path, data, { mode: 0o600, flag: 'a' }));
  }

  configure(limits: Partial<LogLimits>): void {
    this.limits = { ...this.limits, ...limits };
  }

  write(level: LogLevel, area: string, event: string, fields: LogFields = {}): boolean {
    if (this.closed) return false;
    try {
      return this.accept(level, area, event, fields);
    } catch (error) {
      this.stats.dropped++;
      this.report('dropped', 1, errorCode(error));
      return false;
    }
  }

  private accept(level: LogLevel, area: string, event: string, fields: LogFields): boolean {
    const suppressed = this.admit(`${area}\0${event}`, level);
    if (suppressed === undefined) return false;
    const record = this.record(level, area, event, fields, suppressed);
    this.recentRecords.push(record);
    if (this.recentRecords.length > 32) this.recentRecords.shift();
    this.enqueue(this.serialize(record));
    if (levels[level] >= levels.error || this.queue.length >= this.limits.queueLines)
      return this.flush(level === 'fatal');
    this.schedule();
    return true;
  }

  recent(): readonly LogRecord[] {
    return this.recentRecords;
  }

  health(): LogHealth {
    return { ...this.stats, pending: this.queue.length };
  }

  flush(durable = false): boolean {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.queue.length) return true;
    if (!durable && this.now() < this.retryAt) {
      this.trimQueue();
      this.schedule();
      return false;
    }
    try {
      this.drain();
    } catch (error) {
      if (this.recover(error)) {
        this.settle(durable);
        return true;
      }
      this.fail(error);
      return false;
    }
    this.settle(durable);
    return true;
  }

  close(): void {
    if (this.closed) return;
    this.reportSuppressed();
    this.flush(true);
    this.closed = true;
    clearTimeout(this.timer);
  }

  sweep(): SweepResult {
    const result: SweepResult = { removed: 0, bytes: 0, failed: 0 };
    const current = this.file?.path;
    const files = storedFiles(this.directory, isLogFile);
    const cutoff = this.now() - this.limits.retentionDays * DAY;
    let total = files.reduce((sum, file) => sum + file.bytes, 0);
    for (const file of files) {
      if (file.path === current) continue;
      const expired = (hourOf(file.name) ?? 0) + 60 * 60 * 1000 <= cutoff;
      if (!expired && total <= this.limits.totalBytes) continue;
      try {
        unlinkSync(file.path);
        total -= file.bytes;
        result.removed++;
        result.bytes += file.bytes;
      } catch {
        result.failed++;
      }
    }
    return result;
  }

  private admit(key: string, level: LogLevel): number | undefined {
    if (level === 'fatal') return 0;
    const now = this.now();
    const burst = this.bursts.get(key);
    if (!burst || now - burst.since >= this.limits.burstWindowMs) {
      if (this.bursts.size >= 256) this.bursts.clear();
      this.bursts.set(key, { since: now, count: 1, suppressed: 0 });
      return burst?.suppressed ?? 0;
    }
    burst.count++;
    if (burst.count <= this.limits.burst) return 0;
    burst.suppressed++;
    this.stats.suppressed++;
    return undefined;
  }

  private reportSuppressed() {
    let count = 0;
    for (const burst of this.bursts.values()) count += burst.suppressed;
    this.bursts.clear();
    if (count) this.enqueue(this.serialize(this.record('warn', 'log', 'suppressed', {}, count)));
  }

  private record(
    level: LogLevel,
    area: string,
    event: string,
    fields: LogFields,
    suppressed: number,
  ): LogRecord {
    const { error, data } = fields;
    return {
      at: new Date(this.now()).toISOString(),
      run: this.run,
      seq: ++this.sequence,
      pid: process.pid,
      process: fields.process ?? 'main',
      level,
      area,
      event,
      ...(fields.sessionId && { sessionId: clip(fields.sessionId, 128) }),
      ...(fields.turnId && { turnId: clip(fields.turnId, 128) }),
      ...(fields.traceId && { traceId: clip(fields.traceId, 128) }),
      ...(fields.message && { message: this.redactor.text(fields.message, 2048) }),
      ...(error !== undefined && { error: this.redactor.failure(error) }),
      ...(data && { data: this.redactor.value(data) }),
      ...(suppressed > 0 && { suppressed }),
    };
  }

  private serialize(record: LogRecord): string {
    const line = JSON.stringify(record);
    if (Buffer.byteLength(line) <= this.limits.lineBytes) return line;
    this.stats.truncated++;
    this.report('truncated', 1);
    const { data: _data, error, message, ...rest } = record;
    const text = (value: unknown, limit: number) =>
      typeof value === 'string' ? clip(value, limit) : undefined;
    return JSON.stringify({
      ...rest,
      ...(message && { message: clip(message, 512) }),
      ...(error && {
        error: {
          name: text(error.name, 64),
          message: text(error.message, 256),
          code: error.code,
          stack: text(error.stack, 1024),
        },
      }),
      truncated: true,
    });
  }

  private enqueue(line: string) {
    this.queue.push(line);
    this.trimQueue();
  }

  private trimQueue() {
    const excess = this.queue.length - this.limits.queueLines;
    if (excess <= 0) return;
    this.queue.splice(0, excess);
    this.stats.dropped += excess;
    this.report('dropped', excess);
  }

  private schedule() {
    if (this.timer || this.closed) return;
    const wait = Math.max(this.limits.flushMs, this.retryAt - this.now());
    this.timer = setTimeout(() => this.flush(), wait);
    this.timer.unref();
  }

  private drain() {
    while (this.queue.length) {
      const target = this.target(Buffer.byteLength(this.queue[0]!) + 1);
      const room = this.limits.fileBytes - target.bytes;
      let count = 0;
      let bytes = 0;
      for (const line of this.queue) {
        const size = Buffer.byteLength(line) + 1;
        if (count && bytes + size > room) break;
        count++;
        bytes += size;
      }
      this.append(target.path, this.queue.slice(0, count).join('\n') + '\n');
      target.bytes += bytes;
      this.queue.splice(0, count);
      this.stats.written += count;
    }
  }

  private target(bytes: number) {
    const hour = hourKey(this.now());
    if (this.file && this.file.hour === hour) {
      if (!this.file.bytes || this.file.bytes + bytes <= this.limits.fileBytes) return this.file;
      this.file = this.open(hour, this.file.index + 1);
      this.sweep();
      return this.file;
    }
    ensurePrivateDirectory(this.directory);
    const prefix = `nisyro-${hour}-`;
    const latest = storedFiles(
      this.directory,
      (name) => isLogFile(name) && name.startsWith(prefix),
    );
    const last = latest.at(-1);
    const index = last ? Number(filePattern.exec(last.name)![5]) : 0;
    this.file = this.open(
      hour,
      last && last.bytes + bytes > this.limits.fileBytes ? index + 1 : index,
    );
    this.sweep();
    return this.file;
  }

  private open(hour: string, index: number) {
    const bounded = Math.min(index, 999);
    const path = join(this.directory, `nisyro-${hour}-${String(bounded).padStart(3, '0')}.jsonl`);
    let bytes = fileSize(path);
    if (!endsWithNewline(path, bytes)) {
      this.append(path, '\n');
      bytes++;
    }
    return { path, hour, index: bounded, bytes };
  }

  private recover(cause: unknown): boolean {
    this.file = undefined;
    const code = errorCode(cause);
    if (code !== 'ENOENT' && code !== 'ENOSPC' && code !== 'EDQUOT') return false;
    try {
      if (code !== 'ENOENT') this.release();
      this.drain();
      return true;
    } catch {
      this.file = undefined;
      return false;
    }
  }

  private release() {
    const files = storedFiles(this.directory, isLogFile);
    for (const file of files.slice(0, Math.floor(files.length / 4))) unlinkSync(file.path);
  }

  private fail(error: unknown) {
    this.countFailure(error);
    this.retryAt = this.now() + this.backoff;
    this.backoff = Math.min(this.backoff * 2, 60_000);
    this.trimQueue();
    this.schedule();
  }

  private settle(durable: boolean) {
    this.retryAt = 0;
    this.backoff = 1000;
    if (!durable || !this.file) return;
    try {
      const fd = openSync(this.file.path, 'r+');
      try {
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    } catch (error) {
      this.countFailure(error);
    }
  }

  private countFailure(error: unknown) {
    const code = errorCode(error);
    this.stats.failures++;
    this.stats.lastFailure = { at: this.now(), code };
    this.report('write-failure', 1, code);
  }
}

export interface LogQuery {
  limit?: number;
  bytes?: number;
  since?: number;
  level?: LogLevel;
  sessionId?: string;
  run?: string;
}

export interface LogPage {
  records: LogRecord[];
  corrupt: number;
  truncated: boolean;
}

function isRecord(value: unknown): value is LogRecord {
  return (
    typeof value === 'object' &&
    value !== null &&
    'at' in value &&
    typeof value.at === 'string' &&
    'level' in value &&
    typeof value.level === 'string' &&
    Object.hasOwn(levels, value.level) &&
    'area' in value &&
    typeof value.area === 'string' &&
    'event' in value &&
    typeof value.event === 'string'
  );
}

function readTail(path: string, limit: number): { text: string; truncated: boolean } {
  const fd = openSync(path, 'r');
  try {
    const { size } = fstatSync(fd);
    const length = Math.min(size, limit);
    const buffer = Buffer.alloc(length);
    let read = 0;
    while (read < length) {
      const count = readSync(fd, buffer, read, length - read, size - length + read);
      if (!count) break;
      read += count;
    }
    const text = buffer.toString('utf8', 0, read);
    if (length === size) return { text, truncated: false };
    return { text: text.slice(text.indexOf('\n') + 1), truncated: true };
  } finally {
    closeSync(fd);
  }
}

export function readLog(directory: string, query: LogQuery = {}): LogPage {
  const limit = query.limit ?? 500;
  let budget = query.bytes ?? 4 * 1024 * 1024;
  const page: LogPage = { records: [], corrupt: 0, truncated: false };
  const minimum = levels[query.level ?? 'debug'];
  const files = storedFiles(directory, isLogFile).reverse();
  for (const file of files) {
    if (query.since !== undefined && (hourOf(file.name) ?? 0) + 60 * 60 * 1000 <= query.since)
      break;
    if (budget <= 0 || page.records.length >= limit) {
      page.truncated = true;
      break;
    }
    const tail = readTail(file.path, budget);
    budget -= Math.min(file.bytes, budget);
    page.truncated ||= tail.truncated;
    for (const line of tail.text.split('\n').reverse()) {
      if (!line.trim()) continue;
      let record: unknown;
      try {
        record = JSON.parse(line);
      } catch {
        page.corrupt++;
        continue;
      }
      if (!isRecord(record)) {
        page.corrupt++;
        continue;
      }
      if (levels[record.level] < minimum) continue;
      if (query.sessionId && record.sessionId !== query.sessionId) continue;
      if (query.run && record.run !== query.run) continue;
      if (query.since !== undefined && Date.parse(record.at) < query.since) continue;
      if (page.records.length >= limit) {
        page.truncated = true;
        break;
      }
      page.records.push(record);
    }
  }
  return page;
}
