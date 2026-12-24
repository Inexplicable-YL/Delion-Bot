import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { localLog, logEvent } from '../../../../src/core/data/diagnostics/health';
import { readLog } from '../../../../src/core/data/diagnostics/log';
import {
  diagnosticsRuntime,
  startDiagnostics,
  type DiagnosticsRuntime,
} from '../../../../src/core/data/diagnostics/runtime';

let root: string;
let started: DiagnosticsRuntime[];

const host = {
  version: '1.0.0',
  versions: {},
  migrations: () => ({ applied: 0, expected: 0, missing: [], unknown: [], lastAppliedAt: null }),
};

function start(output = { error: vi.fn(), warn: vi.fn() }) {
  const runtime = startDiagnostics({
    userData: root,
    host,
    target: new EventEmitter() as NodeJS.Process,
    output,
  });
  started.push(runtime);
  return { runtime, output };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'nisyro-runtime-'));
  started = [];
});

afterEach(() => {
  for (const runtime of started) runtime.stop();
  rmSync(root, { recursive: true, force: true });
});

it('copies console errors to the log and leaves the console output unchanged', () => {
  const error = vi.fn();
  const warn = vi.fn();
  const { runtime, output } = start({ error, warn });
  const failure = new Error('disk');
  output.error('写入失败', { code: 5 }, failure);
  output.warn('slow %s', 'query');
  expect(error).toHaveBeenCalledWith('写入失败', { code: 5 }, failure);
  expect(warn).toHaveBeenCalledWith('slow %s', 'query');
  runtime.log.flush();
  expect(readLog(runtime.paths.log).records.slice(0, 2)).toMatchObject([
    { level: 'warn', area: 'console', message: 'slow query' },
    {
      level: 'error',
      area: 'console',
      message: '写入失败 { code: 5 }',
      error: { message: 'disk' },
    },
  ]);
  runtime.stop();
  expect(output.error).toBe(error);
  expect(output.warn).toBe(warn);
});

it('leaves request content out of copied console objects', () => {
  const { runtime, output } = start();
  output.error('Request failed', { status: 400, body: 'PRIVATE PROMPT TEXT' });
  runtime.log.flush();
  const [record] = readLog(runtime.paths.log).records;
  expect(record?.message).toContain('Request failed { status: 400');
  expect(record?.message).not.toContain('PRIVATE');
});

it('never throws into the code that reports a malformed error', () => {
  const { runtime, output } = start();
  const error = Object.defineProperty(new Error('x'), 'message', { value: 42 });
  const unreadable = new Proxy(
    {},
    {
      ownKeys() {
        throw new Error('revoked');
      },
    },
  );
  expect(() => output.error('failed', error)).not.toThrow();
  expect(() => output.warn('failed', unreadable)).not.toThrow();
  expect(() => runtime.log.write('error', 'app', 'failed', { data: { unreadable } })).not.toThrow();
  expect(runtime.crashes.record({ kind: 'uncaught-exception', error })).toMatchObject({
    error: { message: '[number]' },
  });
});

it('does not loop when writing the log itself reports to the console', () => {
  const { runtime, output } = start();
  const write = vi.spyOn(runtime.log, 'write').mockImplementation(() => {
    output.error('log failed');
    return false;
  });
  output.error('first');
  expect(write).toHaveBeenCalledTimes(1);
});

it('replaces an earlier runtime and stops accepting events after it ends', () => {
  const first = start().runtime;
  const second = start().runtime;
  expect(diagnosticsRuntime()).toBe(second);
  expect(second.previous).toBeUndefined();
  first.stop();
  expect(localLog()).toBe(second.log);
  second.stop();
  expect(diagnosticsRuntime()).toBeUndefined();
  expect(() => logEvent('error', 'app', 'after-stop')).not.toThrow();
  expect(readLog(second.paths.log).records.map(({ event }) => event)).not.toContain('after-stop');
});

it('starts even when the diagnostics directory cannot be created', () => {
  writeFileSync(join(root, 'diagnostics'), '');
  const { runtime, output } = start();
  expect(() => output.error('still works')).not.toThrow();
  expect(runtime.log.health().pending).toBeGreaterThan(0);
});
