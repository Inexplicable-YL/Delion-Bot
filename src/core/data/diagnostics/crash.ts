import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { crashKinds, type CrashKind } from '../../protocol/diagnostics';
import type { LocalLog, LogLevel, SweepResult } from './log';
import { ensurePrivateDirectory, storedFiles, type StoredFile } from './paths';
import { errorCode, errorField, Redactor } from './redact';

export interface CrashInput {
  kind: CrashKind;
  process?: 'main' | 'renderer' | 'child';
  error?: unknown;
  details?: Record<string, unknown>;
  sessionId?: string;
  turnId?: string;
}

export interface CrashRecord {
  schemaVersion: 1;
  id: string;
  at: string;
  kind: CrashKind;
  process: 'main' | 'renderer' | 'child';
  run: string;
  version: string;
  platform: string;
  uptimeMs: number;
  fingerprint: string;
  sessionId?: string;
  turnId?: string;
  error?: Record<string, unknown>;
  details?: unknown;
  recent: { at: string; level: string; area: string; event: string }[];
}

export interface RunMarker {
  run: string;
  pid: number;
  startedAt: string;
  version: string;
}

export interface CrashLimits {
  files: number;
  perRun: number;
  retentionDays: number;
  dedupeMs: number;
}

export const defaultCrashLimits: CrashLimits = {
  files: 100,
  perRun: 20,
  retentionDays: 30,
  dedupeMs: 60_000,
};

interface CrashOptions {
  directory: string;
  marker: string;
  log: LocalLog;
  version: string;
  limits?: Partial<CrashLimits>;
  redactor?: Redactor;
  now?: () => number;
  report?: (code: string) => void;
}

const DAY = 24 * 60 * 60 * 1000;
const eventLevels: Partial<Record<CrashKind, LogLevel>> = {
  'renderer-error': 'error',
  'unclean-exit': 'warn',
};
export const isCrashFile = (name: string) => /^crash-\d{8}T\d{9}Z-[\da-f]{8}\.json$/.test(name);

function stackFrames(stack: unknown): string[] {
  if (typeof stack !== 'string') return [];
  return stack
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('at '))
    .slice(0, 4)
    .map((line) => line.replace(/\(.*[\\/]/, '(').replace(/:\d+:\d+\)?$/, ''));
}

export function crashFingerprint(kind: CrashKind, error: unknown, details?: unknown): string {
  const failure = error instanceof Error ? error : undefined;
  const name = failure && errorField(failure, 'name');
  const stack = failure && errorField(failure, 'stack');
  const parts = [
    kind,
    typeof name === 'string' ? name : typeof error,
    failure ? errorCode(failure) : '',
    ...stackFrames(stack),
    stack || details === undefined ? '' : JSON.stringify(details),
  ];
  return createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 16);
}

export function writeDurably(path: string, data: string | Uint8Array): void {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    const fd = openSync(temporary, 'wx', 0o600);
    try {
      writeFileSync(fd, data);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

export class CrashRecorder {
  private readonly options: Required<Omit<CrashOptions, 'limits'>>;
  private limits: CrashLimits;
  private readonly started: number;
  private readonly seen = new Map<string, { at: number; repeated: number }>();
  private readonly counts = new Map<CrashKind, number>();
  private failures = 0;

  constructor(options: CrashOptions) {
    this.options = {
      ...options,
      redactor: options.redactor ?? new Redactor(),
      now: options.now ?? Date.now,
      report: options.report ?? (() => undefined),
    };
    this.limits = { ...defaultCrashLimits, ...options.limits };
    this.started = this.options.now();
  }

  configure(limits: Partial<CrashLimits>): void {
    Object.assign(this.limits, limits);
  }

  begin(): RunMarker | undefined {
    const { marker, log, version } = this.options;
    let previous: RunMarker | undefined;
    try {
      previous = readMarker(marker);
      ensurePrivateDirectory(join(marker, '..'));
      writeDurably(
        marker,
        JSON.stringify({
          run: log.run,
          pid: process.pid,
          startedAt: new Date(this.started).toISOString(),
          version,
        } satisfies RunMarker),
      );
    } catch (error) {
      this.failed(error);
    }
    if (previous) {
      this.record({ kind: 'unclean-exit', details: { previous } });
    }
    return previous;
  }

  end(): void {
    try {
      const current = readMarker(this.options.marker);
      if (current?.run === this.options.log.run) rmSync(this.options.marker, { force: true });
    } catch (error) {
      this.failed(error);
    }
  }

  record(input: CrashInput): CrashRecord | undefined {
    try {
      return this.capture(input);
    } catch (error) {
      this.failed(error);
      return undefined;
    }
  }

  private capture(input: CrashInput): CrashRecord | undefined {
    const { log, now, redactor, version, directory } = this.options;
    const at = now();
    const origin = input.process ?? 'main';
    const fingerprint = crashFingerprint(input.kind, input.error, input.details);
    log.write(eventLevels[input.kind] ?? 'fatal', 'crash', input.kind, {
      process: origin,
      ...(input.error !== undefined && { error: input.error }),
      ...(input.sessionId && { sessionId: input.sessionId }),
      ...(input.turnId && { turnId: input.turnId }),
      data: { ...input.details, fingerprint },
    });
    const known = this.seen.get(fingerprint);
    if (known && at - known.at < this.limits.dedupeMs) {
      known.repeated++;
      return undefined;
    }
    const count = this.counts.get(input.kind) ?? 0;
    if (count >= this.limits.perRun) return undefined;
    if (this.seen.size >= 256) this.seen.clear();
    this.seen.set(fingerprint, { at, repeated: 0 });
    this.counts.set(input.kind, count + 1);
    const id = randomUUID().slice(0, 8);
    const record: CrashRecord = {
      schemaVersion: 1,
      id,
      at: new Date(at).toISOString(),
      kind: input.kind,
      process: origin,
      run: log.run,
      version,
      platform: `${process.platform}-${process.arch}`,
      uptimeMs: Math.max(0, at - this.started),
      fingerprint,
      ...(input.sessionId && { sessionId: input.sessionId }),
      ...(input.turnId && { turnId: input.turnId }),
      ...(input.error !== undefined && { error: redactor.failure(input.error) }),
      ...(input.details && { details: redactor.value(input.details) }),
      recent: log
        .recent()
        .slice(-20)
        .map(({ at, level, area, event }) => ({ at, level, area, event })),
    };
    try {
      ensurePrivateDirectory(directory);
      const stamp = record.at.replace(/[-:.]/g, '');
      writeDurably(join(directory, `crash-${stamp}-${id}.json`), JSON.stringify(record, null, 2));
      this.sweep();
    } catch (error) {
      this.failed(error);
    }
    return record;
  }

  health() {
    let recorded = 0;
    for (const count of this.counts.values()) recorded += count;
    return { recorded, failures: this.failures };
  }

  sweep(): SweepResult {
    const result: SweepResult = { removed: 0, bytes: 0, failed: 0 };
    const files = storedFiles(this.options.directory, isCrashFile);
    const cutoff = this.options.now() - this.limits.retentionDays * DAY;
    const excess = files.length - this.limits.files;
    for (const [index, file] of files.entries()) {
      if (index >= excess && crashTime(file) >= cutoff) continue;
      try {
        unlinkSync(file.path);
        result.removed++;
        result.bytes += file.bytes;
      } catch {
        result.failed++;
      }
    }
    return result;
  }

  private failed(error: unknown) {
    const code = errorCode(error);
    this.failures++;
    this.options.report(code);
    this.options.log.write('error', 'crash', 'record-failed', { data: { code } });
  }
}

function crashTime(file: StoredFile): number {
  const match = /^crash-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z/.exec(file.name);
  if (!match) return file.modifiedAt;
  const [year, month, day, hour, minute, second, ms] = match.slice(1).map(Number);
  return Date.UTC(year!, month! - 1, day, hour, minute, second, ms);
}

function readMarker(path: string): RunMarker | undefined {
  let source: string;
  try {
    source = readFileSync(path, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return undefined;
    throw error;
  }
  const unknown: RunMarker = { run: 'unknown', pid: 0, startedAt: '', version: '' };
  try {
    const value: unknown = JSON.parse(source);
    if (!value || typeof value !== 'object') return unknown;
    const field = (key: string) => {
      const item: unknown = Reflect.get(value, key);
      return typeof item === 'string' ? item.slice(0, 128) : '';
    };
    const pid: unknown = Reflect.get(value, 'pid');
    return {
      run: field('run') || 'unknown',
      pid: typeof pid === 'number' ? pid : 0,
      startedAt: field('startedAt'),
      version: field('version'),
    };
  } catch {
    return unknown;
  }
}

export interface CrashPage {
  records: CrashRecord[];
  corrupt: number;
  total: number;
}

export function readCrashes(directory: string, limit = 20): CrashPage {
  const files = storedFiles(directory, isCrashFile).reverse();
  const page: CrashPage = { records: [], corrupt: 0, total: files.length };
  for (const file of files.slice(0, limit)) {
    try {
      const value = JSON.parse(readFileSync(file.path, 'utf8')) as Partial<CrashRecord>;
      if (
        value.schemaVersion !== 1 ||
        typeof value.at !== 'string' ||
        !crashKinds.some((kind) => kind === value.kind)
      )
        throw new Error('Invalid crash record.');
      page.records.push(value as CrashRecord);
    } catch {
      page.corrupt++;
    }
  }
  return page;
}

function rejectionReason(text: string): Error {
  const [headline = ''] = text.split('\n', 1);
  const match = /^([A-Za-z]{1,40}Error|Error): ?/.exec(headline);
  const reason = new Error(match ? headline.slice(match[0].length) : headline);
  if (match) reason.name = match[1]!;
  reason.stack = text;
  return reason;
}

export function installProcessGuards(
  target: Pick<NodeJS.Process, 'on' | 'off'>,
  crashes: Pick<CrashRecorder, 'record'>,
): () => void {
  const exception = (error: unknown, origin: string) => {
    crashes.record({
      kind: origin === 'unhandledRejection' ? 'unhandled-rejection' : 'uncaught-exception',
      error,
    });
  };
  const warning = (error: Error) => {
    if (error.name !== 'UnhandledPromiseRejectionWarning' || typeof error.message !== 'string')
      return;
    if (error.message.startsWith('Unhandled promise rejection. ')) return;
    crashes.record({ kind: 'unhandled-rejection', error: rejectionReason(error.message) });
  };
  target.on('uncaughtExceptionMonitor', exception);
  target.on('warning', warning);
  return () => {
    target.off('uncaughtExceptionMonitor', exception);
    target.off('warning', warning);
  };
}
