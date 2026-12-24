import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LocalLog, readLog, type LogLimits } from '../../../../src/core/data/diagnostics/log';

const HOUR = 60 * 60_000;
const start = Date.UTC(2026, 0, 2, 3, 30);
let root: string;
let now: number;
const logs: LocalLog[] = [];

const failure = (code: string) => Object.assign(new Error(code), { code });
function open(limits: Partial<LogLimits> = {}, append?: (path: string, data: string) => void) {
  const reports: [string, number, string | undefined][] = [];
  const log = new LocalLog({
    directory: join(root, 'log'),
    now: () => now,
    limits,
    ...(append && { append }),
    report: (kind, amount, code) => reports.push([kind, amount, code]),
  });
  logs.push(log);
  return { log, reports };
}
const files = () => readdirSync(join(root, 'log')).sort();

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'nisyro-log-'));
  now = start;
});

afterEach(() => {
  for (const log of logs.splice(0)) log.close();
  rmSync(root, { recursive: true, force: true });
});

describe('LocalLog', () => {
  it('writes correlated, redacted records that can be queried by session', () => {
    const { log } = open();
    const secret = 'sk-' + 'a'.repeat(32);
    log.write('error', 'storage', 'write-failed', {
      message: `rejected ${secret}`,
      error: failure('ENOSPC'),
      sessionId: 's1',
      turnId: 't1',
      traceId: 'x1',
    });
    log.write('info', 'app', 'other', { sessionId: 's2' });
    log.flush();
    expect(readFileSync(join(root, 'log', files()[0]!), 'utf8')).not.toContain(secret);
    const { records } = readLog(join(root, 'log'), { sessionId: 's1' });
    expect(records).toMatchObject([
      { level: 'error', turnId: 't1', traceId: 'x1', run: log.run, error: { code: 'ENOSPC' } },
    ]);
  });

  it('rotates every hour and when a file is full', () => {
    const { log } = open({ fileBytes: 600, burst: 1000 });
    for (let index = 0; index < 8; index++) log.write('error', 'app', `event-${index}`);
    now += HOUR;
    log.write('error', 'app', 'next-hour');
    const names = files();
    expect(names.filter((name) => name.includes('2026010203')).length).toBeGreaterThan(1);
    expect(names.at(-1)).toBe('nisyro-2026010204-000.jsonl');
    expect(readLog(join(root, 'log')).records).toHaveLength(9);
  });

  it('removes files past the age limit exactly at the boundary, then the oldest over the total', () => {
    const directory = join(root, 'log');
    mkdirSync(directory);
    const write = (name: string, bytes: number) =>
      writeFileSync(join(directory, name), 'x'.repeat(bytes));
    write('nisyro-2026010102-000.jsonl', 10);
    write('nisyro-2026010103-000.jsonl', 10);
    write('nisyro-2026010200-000.jsonl', 400);
    write('nisyro-2026010201-000.jsonl', 400);
    write('notes.txt', 5000);
    const { log } = open({ retentionDays: 1, totalBytes: 500 });
    expect(log.sweep()).toMatchObject({ removed: 3, failed: 0 });
    expect(files()).toEqual(['nisyro-2026010201-000.jsonl', 'notes.txt']);
  });

  it('keeps records in memory while writes fail, retries, and counts what it had to drop', () => {
    let broken = true;
    const { log, reports } = open({ queueLines: 3, burst: 1000 }, (path, data) => {
      if (broken) throw failure('EACCES');
      appendFileSync(path, data);
    });
    for (let index = 0; index < 5; index++) log.write('error', 'app', `event-${index}`);
    expect(log.health()).toMatchObject({ pending: 3, dropped: 2, lastFailure: { code: 'EACCES' } });
    expect(reports).toContainEqual(['write-failure', 1, 'EACCES']);
    broken = false;
    now += 120_000;
    expect(log.flush()).toBe(true);
    expect(readLog(join(root, 'log')).records.map(({ event }) => event)).toEqual([
      'event-4',
      'event-3',
      'event-2',
    ]);
  });

  it('frees its oldest files when the disk is full and then continues', () => {
    const directory = join(root, 'log');
    mkdirSync(directory);
    for (let hour = 0; hour < 4; hour++)
      writeFileSync(join(directory, `nisyro-202601010${hour}-000.jsonl`), 'x\n');
    let full = true;
    const { log } = open({}, (path, data) => {
      if (full) {
        full = false;
        throw failure('ENOSPC');
      }
      appendFileSync(path, data);
    });
    expect(log.write('error', 'app', 'kept')).toBe(true);
    expect(files()).not.toContain('nisyro-2026010100-000.jsonl');
    expect(readLog(directory).records[0]).toMatchObject({ event: 'kept' });
  });

  it('recreates a deleted directory', () => {
    const { log } = open();
    log.write('error', 'app', 'first');
    rmSync(join(root, 'log'), { recursive: true });
    log.write('error', 'app', 'second');
    expect(readLog(join(root, 'log')).records.map(({ event }) => event)).toEqual(['second']);
  });

  it('continues on a new line after a torn write and reports the damaged line', () => {
    const { log } = open();
    log.write('error', 'app', 'first');
    log.close();
    appendFileSync(join(root, 'log', files()[0]!), '{"at":"2026');
    const { log: restarted } = open();
    restarted.write('error', 'app', 'second');
    const page = readLog(join(root, 'log'));
    expect(page.corrupt).toBe(1);
    expect(page.records.map(({ event }) => event)).toEqual(['second', 'first']);
  });

  it('limits repeated events and says how many were left out', () => {
    const { log } = open({ burst: 3, burstWindowMs: 1000 });
    for (let index = 0; index < 10; index++) log.write('warn', 'app', 'loop');
    now += 1000;
    log.write('warn', 'app', 'loop');
    log.flush();
    const { records } = readLog(join(root, 'log'));
    expect(records).toHaveLength(4);
    expect(records[0]).toMatchObject({ suppressed: 7 });
  });

  it('shortens an oversized record and marks it', () => {
    const { log, reports } = open({ lineBytes: 1024 });
    log.write('error', 'app', 'large', {
      data: Object.fromEntries(
        Array.from({ length: 40 }, (_, key) => [`k${key}`, 'v'.repeat(200)]),
      ),
    });
    expect(readLog(join(root, 'log')).records[0]).toMatchObject({
      event: 'large',
      truncated: true,
    });
    expect(reports).toContainEqual(['truncated', 1, undefined]);
  });

  it('reads only the newest part of a large log', () => {
    const { log } = open({ burst: 1000 });
    for (let index = 0; index < 50; index++) log.write('error', 'app', `event-${index}`);
    const page = readLog(join(root, 'log'), { bytes: 1000 });
    expect(page.truncated).toBe(true);
    expect(page.records[0]?.event).toBe('event-49');
    expect(page.records.length).toBeLessThan(50);
  });
});
