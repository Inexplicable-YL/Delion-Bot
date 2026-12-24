import Database from 'better-sqlite3';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { countDiagnostic } from '../../../../src/core/data/diagnostics/health';
import { hostPorts } from '../../../../src/core/ports';
import { diagnosticsHandlers } from '../../../../src/modules/settings/main/diagnostics';
import { installCoreSchema, provideTestHostPorts } from '../../../core/host-mock';

let root: string;
let db: Database.Database;
const reveal = vi.fn();
const pickSavePath = vi.fn(async (): Promise<string | null> => null);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'nisyro-diagnostics-handlers-'));
  db = new Database(join(root, 'nisyro.db'));
  db.exec('CREATE TABLE workspace_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  installCoreSchema(db);
  provideTestHostPorts({ database: () => db, paths: { userData: () => root } });
  provideTestHostPorts({
    database: () => db,
    paths: { userData: () => root },
    desktop: { ...hostPorts().desktop, reveal, pickSavePath },
  });
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

it('creates, saves and deletes a bundle only through explicit calls', async () => {
  const handlers = diagnosticsHandlers;
  const { name } = await handlers.createDiagnosticBundle({ level: 'minimal', days: 1 });
  expect(await handlers.diagnosticBundles(undefined)).toMatchObject([{ name }]);

  expect(await handlers.saveDiagnosticBundle(name)).toBeNull();
  const target = join(root, 'copy.zip');
  pickSavePath.mockResolvedValueOnce(target);
  expect(await handlers.saveDiagnosticBundle(name)).toBe(target);
  expect(readFileSync(target).subarray(0, 2).toString()).toBe('PK');

  await handlers.revealDiagnosticBundle(name);
  expect(reveal).toHaveBeenCalledWith(expect.stringContaining(name));
  await expect(handlers.saveDiagnosticBundle('../../nisyro.db')).rejects.toThrow();
  await handlers.deleteDiagnosticBundle(name);
  expect(await handlers.diagnosticBundles(undefined)).toEqual([]);
});

it('stores retention choices and clears counters', async () => {
  const handlers = diagnosticsHandlers;
  await handlers.setDiagnosticsRetention({ taskDays: 7 });
  expect(await handlers.diagnosticsRetention(undefined)).toMatchObject({ taskDays: 7, logDays: 7 });
  countDiagnostic('corrupt', 'trace_events');
  expect((await handlers.diagnosticsHealth({ deep: false })).writes.corrupt).toBeGreaterThan(0);
  await handlers.resetDiagnosticCounters(undefined);
  expect((await handlers.diagnosticsHealth({ deep: false })).counters).toEqual([]);
});
