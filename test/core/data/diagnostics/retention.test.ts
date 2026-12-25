import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { counters, resetCounters } from '../../../../src/core/data/diagnostics/health';
import {
  dayMs,
  lastSweep,
  retentionPolicy,
  startRetention,
  sweepStorage,
} from '../../../../src/core/data/diagnostics/retention';
import { installCoreSchema } from '../../host-mock';

let db: Database.Database;
let root: string;

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  root = mkdtempSync(join(tmpdir(), 'nisyro-retention-'));
  db = new Database(':memory:');
  db.exec('CREATE TABLE workspace_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  installCoreSchema(db);
  db.pragma('foreign_keys = OFF');
  resetCounters(db);
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
  vi.restoreAllMocks();
});

it('recovers from a corrupt sweep report on the next cleanup', () => {
  db.prepare("INSERT INTO workspace_settings VALUES ('diagnostics-last-sweep', ?)").run('{broken');
  expect(lastSweep(db)).toBeNull();
  expect(counters(db).total).toContainEqual(expect.objectContaining({ kind: 'corrupt' }));
  const report = sweepStorage(() => db, []);
  expect(lastSweep(db)).toEqual(report);
});

it('enforces the built-in cutoff across audit tables even with a saved preference', () => {
  const cutoff = Date.now() - dayMs;
  const sweepAt = cutoff + retentionPolicy.recordDays * dayMs;
  const tables = ['tool_audit', 'model_attempts', 'trace_events', 'permission_decisions'];
  db.prepare("INSERT INTO workspace_settings VALUES ('diagnostics-retention', ?)").run(
    '{"recordDays":10}',
  );
  const insert = (id: string, at: number) =>
    db.exec(`
      INSERT INTO tool_audit (session_id, trace_id, tool_call_id, tool_name, started_at, duration_ms,
          child_count, permission) VALUES ('${id}', 'x', 'c', 'read', ${at}, 1, 0, 'allowed');
      INSERT INTO model_attempts (session_id, metrics, created_at) VALUES ('${id}', '{}', ${at});
      INSERT INTO trace_events (session_id, span_id, kind, name, status, at, attributes)
        VALUES ('${id}', 'x', 'context', 'n', 's', ${at}, '{}');
      INSERT INTO permission_decisions (request_id, session_id, capability, title, decision, scope,
          grant_fingerprints, decided_at)
        VALUES ('${id}', '${id}', 'file', 't', 'deny', 'once', '[]', '${new Date(at).toISOString()}');
    `);
  insert('expired', cutoff - 1);
  insert('boundary', cutoff);
  const report = sweepStorage(() => db, [], sweepAt);
  for (const table of tables)
    expect(db.prepare(`SELECT session_id FROM ${table}`).all()).toEqual([
      { session_id: 'boundary' },
    ]);
  expect(report.areas).toEqual(tables.map((area) => ({ area, removed: 1, bytes: 0, failed: 0 })));
  expect(lastSweep(db)).toEqual(report);
});

it('continues with the other areas when one fails and reports the failure', () => {
  const swept: string[] = [];
  const report = sweepStorage(
    () => db,
    [
      {
        area: 'locked',
        sweep: () => {
          throw Object.assign(new Error('busy'), { code: 'EBUSY' });
        },
      },
      {
        area: 'next',
        sweep: () => {
          swept.push('next');
          return { removed: 2, bytes: 10 };
        },
      },
    ],
  );
  expect(swept).toEqual(['next']);
  expect(report.areas).toEqual([
    { area: 'locked', removed: 0, bytes: 0, failed: 1 },
    { area: 'next', removed: 2, bytes: 10, failed: 0 },
  ]);
  expect(counters(db).total).toContainEqual(
    expect.objectContaining({ kind: 'write-failure', area: 'retention_locked', lastCode: 'EBUSY' }),
  );
});

it('sweeps at startup and on schedule until stopped', () => {
  vi.useFakeTimers();
  const sweep = vi.fn(() => ({ removed: 0 }));
  const stop = startRetention(() => db, [{ area: 'probe', sweep }]);
  expect(sweep).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(6 * 60 * 60_000);
  expect(sweep).toHaveBeenCalledTimes(2);
  stop();
  vi.advanceTimersByTime(12 * 60 * 60_000);
  expect(sweep).toHaveBeenCalledTimes(2);
  vi.useRealTimers();
});
