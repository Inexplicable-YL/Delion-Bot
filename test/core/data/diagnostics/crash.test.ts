import { EventEmitter } from 'node:events';
import { mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CrashRecorder,
  installProcessGuards,
  readCrashes,
  type CrashLimits,
} from '../../../../src/core/data/diagnostics/crash';
import { LocalLog, readLog } from '../../../../src/core/data/diagnostics/log';

const DAY = 24 * 60 * 60_000;
let root: string;
let now: number;
let log: LocalLog;

function recorder(limits: Partial<CrashLimits> = {}, directory = join(root, 'crashes')) {
  const failures: string[] = [];
  const crashes = new CrashRecorder({
    directory,
    marker: join(root, 'run.json'),
    log,
    version: '1.2.3',
    limits,
    now: () => now,
    report: (code) => failures.push(code),
  });
  return { crashes, failures };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'nisyro-crash-'));
  now = Date.UTC(2026, 5, 1);
  log = new LocalLog({ directory: join(root, 'log') });
});

afterEach(() => {
  log.close();
  rmSync(root, { recursive: true, force: true });
});

describe('CrashRecorder', () => {
  it('stores a redacted report with the recent events that led to it', () => {
    const secret = 'sk-' + 'b'.repeat(32);
    log.write('info', 'session', 'opened');
    recorder().crashes.record({
      kind: 'uncaught-exception',
      error: new Error(`request with ${secret} failed`),
      sessionId: 's1',
      turnId: 't1',
    });
    const [record] = readCrashes(join(root, 'crashes')).records;
    expect(JSON.stringify(record)).not.toContain(secret);
    expect(record).toMatchObject({
      kind: 'uncaught-exception',
      version: '1.2.3',
      run: log.run,
      sessionId: 's1',
      turnId: 't1',
    });
    expect(record!.recent).toContainEqual(expect.objectContaining({ event: 'opened' }));
    expect(readLog(join(root, 'log'), { sessionId: 's1' }).records[0]?.level).toBe('fatal');
  });

  it('reports the previous run when it did not end normally, once', () => {
    const first = recorder().crashes;
    expect(first.begin()).toBeUndefined();
    const second = recorder().crashes;
    expect(second.begin()).toMatchObject({ run: log.run, version: '1.2.3' });
    second.end();
    expect(recorder().crashes.begin()).toBeUndefined();
    expect(readCrashes(join(root, 'crashes')).records.map(({ kind }) => kind)).toEqual([
      'unclean-exit',
    ]);
  });

  it('treats a damaged run marker as an unclean exit', () => {
    writeFileSync(join(root, 'run.json'), '{"run":');
    expect(recorder().crashes.begin()).toMatchObject({ run: 'unknown' });
  });

  it('groups repeated failures and limits each kind per run', () => {
    const { crashes } = recorder({ perRun: 2, dedupeMs: 1000 });
    const fail = (name: string, kind: 'renderer-error' | 'uncaught-exception' = 'renderer-error') =>
      crashes.record({ kind, error: Object.assign(new Error(name), { name }) });
    expect(fail('A')).toBeDefined();
    expect(fail('A')).toBeUndefined();
    expect(fail('B')).toBeDefined();
    expect(fail('C')).toBeUndefined();
    expect(fail('D', 'uncaught-exception')).toBeDefined();
  });

  it('keeps the newest reports and removes expired ones', () => {
    const { crashes } = recorder({ files: 3, perRun: 20, dedupeMs: 0, retentionDays: 2 });
    for (let index = 0; index < 5; index++) {
      now += 1000;
      crashes.record({ kind: 'renderer-error', error: new Error(String(index)) });
    }
    expect(readCrashes(join(root, 'crashes')).total).toBe(3);
    now += 2 * DAY + 1;
    expect(crashes.sweep()).toMatchObject({ removed: 3, failed: 0 });
  });

  it('counts a report that cannot be written and still logs the crash', () => {
    const blocked = join(root, 'blocked');
    writeFileSync(blocked, '');
    const { crashes, failures } = recorder({}, blocked);
    crashes.record({ kind: 'uncaught-exception', error: new Error('boom') });
    expect(failures).toHaveLength(1);
    expect(crashes.health().failures).toBe(1);
    expect(readLog(join(root, 'log')).records.map(({ event }) => event)).toContain(
      'uncaught-exception',
    );
  });

  it('skips damaged reports when reading', () => {
    recorder().crashes.record({ kind: 'uncaught-exception', error: new Error('kept') });
    writeFileSync(join(root, 'crashes', 'crash-20260601T000000000Z-aaaaaaaa.json'), '{');
    utimesSync(join(root, 'crashes', 'crash-20260601T000000000Z-aaaaaaaa.json'), 1, 1);
    const page = readCrashes(join(root, 'crashes'));
    expect(page).toMatchObject({ corrupt: 1, total: 2 });
    expect(page.records).toHaveLength(1);
    expect(readdirSync(join(root, 'crashes'))).toHaveLength(2);
  });
});

it('observes process failures without handling them', () => {
  const target = new EventEmitter();
  const { crashes } = recorder({ dedupeMs: 0 });
  const remove = installProcessGuards(target as NodeJS.Process, crashes);
  expect(target.listenerCount('uncaughtException')).toBe(0);
  expect(target.listenerCount('unhandledRejection')).toBe(0);
  target.emit('uncaughtExceptionMonitor', new Error('one'), 'uncaughtException');
  target.emit('uncaughtExceptionMonitor', new Error('two'), 'unhandledRejection');
  const warning = Object.assign(new Error('TypeError: three\n    at run (main.js:1:1)'), {
    name: 'UnhandledPromiseRejectionWarning',
  });
  target.emit('warning', warning);
  target.emit('warning', Object.assign(new Error('old api'), { name: 'DeprecationWarning' }));
  remove();
  target.emit('uncaughtExceptionMonitor', new Error('later'), 'uncaughtException');
  const { records } = readCrashes(join(root, 'crashes'));
  expect(records.map(({ kind }) => kind).sort()).toEqual([
    'uncaught-exception',
    'unhandled-rejection',
    'unhandled-rejection',
  ]);
  expect(records.map(({ error }) => error?.name)).toContain('TypeError');
});
