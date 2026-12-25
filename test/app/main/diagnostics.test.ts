import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readCrashes } from '../../../src/core/data/diagnostics/crash';
import { readLog } from '../../../src/core/data/diagnostics/log';
import type { DiagnosticsRuntime } from '../../../src/core/data/diagnostics/runtime';

const electron = vi.hoisted(
  () => ({ root: '' }) as { root: string; app: EventEmitter; ipc: EventEmitter },
);

vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events');
  electron.app = Object.assign(new Emitter(), {
    getPath: () => electron.root,
    getVersion: () => '1.0.0',
  });
  electron.ipc = new Emitter();
  return { app: electron.app, ipcMain: electron.ipc };
});

import { startAppDiagnostics } from '../../../src/app/main/diagnostics';

let runtime: DiagnosticsRuntime;
const mainFrame = {};
const sender = { mainFrame };
const report = { source: 'error', name: 'TypeError', message: 'x is undefined' };
const crashes = () => readCrashes(runtime.paths.crashes).records;

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  electron.root = mkdtempSync(join(tmpdir(), 'nisyro-app-diagnostics-'));
  runtime = startAppDiagnostics();
});

afterEach(() => {
  runtime.stop();
  electron.app.removeAllListeners();
  electron.ipc.removeAllListeners();
  rmSync(electron.root, { recursive: true, force: true });
  vi.restoreAllMocks();
});

it('records renderer and child process crashes but not normal exits', () => {
  const contents = { getType: () => 'window' };
  electron.app.emit('render-process-gone', {}, contents, { reason: 'crashed', exitCode: 5 });
  electron.app.emit('render-process-gone', {}, contents, { reason: 'clean-exit', exitCode: 0 });
  electron.app.emit('child-process-gone', {}, { type: 'GPU', reason: 'oom', exitCode: 1 });
  expect(
    crashes()
      .map(({ kind, process, details }) => ({
        kind,
        process,
        reason: (details as { reason?: string }).reason,
      }))
      .sort((left, right) => left.kind.localeCompare(right.kind)),
  ).toEqual([
    { kind: 'child-process-gone', process: 'child', reason: 'oom' },
    { kind: 'render-process-gone', process: 'renderer', reason: 'crashed' },
  ]);
});

it('accepts renderer reports only from the main frame and in the expected shape', () => {
  electron.ipc.emit('window:renderer-error', { sender, senderFrame: {} }, report);
  electron.ipc.emit('window:renderer-error', { sender, senderFrame: mainFrame }, { source: 'x' });
  expect(crashes()).toEqual([]);
  electron.ipc.emit('window:renderer-error', { sender, senderFrame: mainFrame }, report);
  expect(crashes()).toMatchObject([
    { kind: 'renderer-error', error: { name: 'TypeError', message: 'x is undefined' } },
  ]);
  runtime.log.flush();
  expect(readLog(runtime.paths.log).records.map(({ event }) => event)).toContain(
    'invalid-error-report',
  );
});

it('logs a failed page load without its address, and ignores cancelled navigation', () => {
  const contents = new EventEmitter();
  electron.app.emit('web-contents-created', {}, contents);
  contents.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'https://private.test', true);
  contents.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'https://private.test', true);
  runtime.log.flush();
  const records = readLog(runtime.paths.log).records.filter(({ event }) => event === 'load-failed');
  expect(records).toMatchObject([{ data: { code: -105 } }]);
  expect(JSON.stringify(records)).not.toContain('private.test');
});
