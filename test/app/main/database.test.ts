import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { Schema } from '../../../src/core/ports';

const state = vi.hoisted(() => ({ root: '' }));
import {
  closeDatabase,
  getDatabase,
  migrationStatus,
  openDatabase,
  SCHEMA_VERSION,
} from '../../../src/app/main/database';
import { workspaceSchema } from '../../../src/modules/workspace/data/schema';
import { remotesSchema } from '../../../src/modules/remotes/data/schema';
import { provideTestHostPorts } from '../../core/host-mock';

const probe: Schema = {
  tables: ['CREATE TABLE IF NOT EXISTS probe (id TEXT PRIMARY KEY)'],
};
const upgradedProbe: Schema = {
  tables: ['CREATE TABLE IF NOT EXISTS probe (id TEXT PRIMARY KEY, note TEXT)'],
  migrations: {
    '20260101-add-note': (db) => {
      db.exec('ALTER TABLE probe ADD COLUMN note TEXT');
    },
  },
};

function freshRoot(): string {
  state.root = mkdtempSync(join(tmpdir(), 'nisyro-db-'));
  provideTestHostPorts({ paths: { userData: () => state.root } });
  return state.root;
}

function openWorkspace() {
  return openDatabase([
    { id: 'workspace', schema: workspaceSchema },
    { id: 'remotes', schema: remotesSchema },
  ]);
}

afterEach(() => {
  closeDatabase();
  rmSync(state.root, { recursive: true, force: true });
});

describe('current database format', () => {
  it('reports missing and unknown migrations', () => {
    freshRoot();
    const db = openWorkspace();
    const status = migrationStatus();
    expect(status).toMatchObject({ applied: status.expected, missing: [], unknown: [] });
    db.prepare("DELETE FROM schema_migrations WHERE module='remotes'").run();
    db.prepare("INSERT INTO schema_migrations VALUES ('future', 'added-later', '')").run();
    expect(migrationStatus()).toMatchObject({
      missing: expect.arrayContaining([expect.stringMatching(/^remotes\//)]),
      unknown: ['future/added-later'],
    });
  });

  it('creates and reopens the current database without losing data', () => {
    freshRoot();
    const db = openWorkspace();
    expect(db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    db.prepare('INSERT INTO workspace_settings VALUES (?, ?)').run('test', 'value');
    closeDatabase();
    expect(
      openWorkspace().prepare("SELECT value FROM workspace_settings WHERE key='test'").get(),
    ).toEqual({ value: 'value' });
  });

  it('reopens through getDatabase with the modules it was opened with', () => {
    freshRoot();
    openDatabase([{ id: 'probe', schema: upgradedProbe }]);
    closeDatabase();
    expect(getDatabase().prepare('SELECT COUNT(*) AS count FROM probe').get()).toEqual({
      count: 0,
    });
  });

  it('records the baseline of every owner and skips its migrations on a new database', () => {
    freshRoot();
    const db = openDatabase([{ id: 'probe', schema: upgradedProbe }]);
    expect(
      db.prepare('SELECT module, name FROM schema_migrations ORDER BY module, name').all(),
    ).toEqual([
      { module: 'app', name: 'baseline' },
      { module: 'core', name: '20261208-agent-inputs' },
      { module: 'core', name: '20261208-agent-turns' },
      { module: 'core', name: '20261210-agent-task-history' },
      { module: 'core', name: '20261215-ptc-scripts-opt-in' },
      { module: 'core', name: '20261215-tool-audit' },
      { module: 'core', name: '20261216-agent-task-persistence' },
      { module: 'core', name: '20261217-agent-task-reply' },
      { module: 'core', name: '20261218-agent-task-state' },
      { module: 'core', name: '20261219-agent-task-cleanup' },
      { module: 'core', name: '20261220-agent-task-outcome' },
      { module: 'core', name: '20261220-model-attempts' },
      { module: 'core', name: '20261224-local-diagnostics' },
      { module: 'core', name: 'baseline' },
      { module: 'probe', name: '20260101-add-note' },
      { module: 'probe', name: 'baseline' },
    ]);
    expect(
      db
        .prepare("SELECT COUNT(*) AS columns FROM pragma_table_info('probe') WHERE name='note'")
        .get(),
    ).toEqual({ columns: 1 });
  });

  it('runs a migration once for a database that predates it', () => {
    freshRoot();
    const db = openDatabase([{ id: 'probe', schema: probe }]);
    db.prepare('INSERT INTO probe VALUES (?)').run('kept');
    expect(
      db
        .prepare("SELECT COUNT(*) AS columns FROM pragma_table_info('probe') WHERE name='note'")
        .get(),
    ).toEqual({ columns: 0 });
    closeDatabase();

    const upgraded = openDatabase([{ id: 'probe', schema: upgradedProbe }]);
    expect(upgraded.prepare('SELECT id, note FROM probe').all()).toEqual([
      { id: 'kept', note: null },
    ]);
    closeDatabase();

    const again = openDatabase([{ id: 'probe', schema: upgradedProbe }]);
    expect(again.prepare('SELECT id, note FROM probe').all()).toEqual([{ id: 'kept', note: null }]);
  });

  it('bounds migrated model diagnostics by session and removes them with their owner', () => {
    freshRoot();
    const db = openWorkspace();
    db.exec(`DROP TABLE model_attempts;
      DROP TABLE trace_events;
      DROP TABLE session_integrity;
      DELETE FROM schema_migrations WHERE module='core'
        AND name IN ('20261220-model-attempts', '20261224-local-diagnostics');
      DROP TRIGGER prune_tool_audit;
      ALTER TABLE tool_audit DROP COLUMN turn_id;
      ALTER TABLE tool_audit DROP COLUMN attempt_id;
      DROP TRIGGER prune_permission_decisions;
      ALTER TABLE permission_decisions DROP COLUMN turn_id;
      ALTER TABLE permission_decisions DROP COLUMN tool_call_id;
      INSERT INTO sessions (id, file, created_at, updated_at) VALUES ('a','','',''), ('b','','','');`);
    closeDatabase();
    const upgraded = openWorkspace();
    upgraded.exec(`INSERT INTO model_attempts (session_id, metrics) VALUES ('b','{}');
      WITH RECURSIVE series(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM series WHERE i<257)
      INSERT INTO model_attempts (session_id, metrics) SELECT 'a',json_object('startedAt', i) FROM series;`);
    expect(
      upgraded
        .prepare(
          `SELECT count(*) AS total, min(json_extract(metrics, '$.startedAt')) AS oldest
      FROM model_attempts WHERE session_id='a'`,
        )
        .get(),
    ).toEqual({ total: 256, oldest: 2 });
    upgraded.prepare("DELETE FROM sessions WHERE id='a'").run();
    expect(upgraded.prepare('SELECT session_id FROM model_attempts').all()).toEqual([
      { session_id: 'b' },
    ]);
  });

  it('copies finished task history into the persisted task table when upgrading', () => {
    freshRoot();
    const db = openWorkspace();
    db.prepare('INSERT INTO sessions (id, file, created_at, updated_at) VALUES (?, ?, ?, ?)').run(
      's1',
      '',
      '2026-12-15T00:00:00.000Z',
      '2026-12-15T00:00:00.000Z',
    );
    db.exec(`CREATE TABLE agent_task_history (
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      task_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      label TEXT NOT NULL,
      status TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      finished_at INTEGER NOT NULL,
      exit_code INTEGER,
      PRIMARY KEY (session_id, task_id)
    )`);
    db.prepare(
      `INSERT INTO agent_task_history
        (session_id, task_id, kind, label, status, started_at, finished_at, exit_code)
       VALUES ('s1', 't1', 'bash', 'build', 'completed', 10, 20, 0)`,
    ).run();
    db.prepare(
      "DELETE FROM schema_migrations WHERE module='core' AND name IN ('20261216-agent-task-persistence', '20261217-agent-task-reply', '20261218-agent-task-state', '20261219-agent-task-cleanup', '20261220-agent-task-outcome')",
    ).run();
    db.exec('DROP TABLE agent_tasks');
    closeDatabase();

    const upgraded = openWorkspace();
    expect(
      upgraded
        .prepare(
          'SELECT task_id AS id, status, started_at AS startedAt, finished_at AS finishedAt, notified, error_code, timed_out FROM agent_tasks',
        )
        .get(),
    ).toEqual({
      id: 't1',
      status: 'completed',
      startedAt: 10,
      finishedAt: 20,
      notified: 1,
      error_code: null,
      timed_out: 0,
    });
    expect(
      upgraded
        .prepare(
          "SELECT COUNT(*) AS columns FROM pragma_table_info('agent_tasks') WHERE name='reply'",
        )
        .get(),
    ).toEqual({ columns: 1 });
    expect(
      upgraded
        .prepare(
          "SELECT COUNT(*) AS columns FROM pragma_table_info('agent_tasks') WHERE name IN ('pid', 'process_start', 'cursor', 'output_truncated', 'remote_target', 'cleanup_pending')",
        )
        .get(),
    ).toEqual({ columns: 6 });
  });

  it('refuses a database whose ledger has a migration this version does not know', () => {
    freshRoot();
    openDatabase([{ id: 'probe', schema: probe }])
      .prepare("INSERT INTO schema_migrations VALUES ('probe', '20270101-future', 'now')")
      .run();
    closeDatabase();
    expect(() => openDatabase([{ id: 'probe', schema: probe }])).toThrow(
      '数据库由更新版本的 Nisyro 创建',
    );
  });

  it('refuses a database with migrations for a module this version does not know', () => {
    freshRoot();
    openDatabase([{ id: 'probe', schema: upgradedProbe }]);
    closeDatabase();

    expect(() => openDatabase([])).toThrow('数据库由更新版本的 Nisyro 创建');
  });

  it('keeps at most 10,000 approval decisions and purges expired rows on write and reopen', () => {
    freshRoot();
    const db = openWorkspace();
    const insert = db.prepare(
      `INSERT INTO permission_decisions
        (request_id, session_id, project_id, capability, title, decision, scope, grant_fingerprints, decided_at)
        VALUES (?, 'session', NULL, 'tool', 'Approve', 'once', 'once', '[]', ?)`,
    );
    const expired = '2020-01-01T00:00:00.000Z';
    insert.run('expired', expired);
    expect(
      db.prepare("SELECT request_id FROM permission_decisions WHERE request_id = 'expired'").get(),
    ).toBeUndefined();
    db.prepare(
      `WITH RECURSIVE decisions(id) AS (
        SELECT 1 UNION ALL SELECT id + 1 FROM decisions WHERE id < 10001
      )
      INSERT INTO permission_decisions
        (request_id, session_id, project_id, capability, title, decision, scope, grant_fingerprints, decided_at)
      SELECT id, 'session', NULL, 'tool', 'Approve', 'once', 'once', '[]', ? FROM decisions`,
    ).run(new Date().toISOString());
    expect(db.prepare('SELECT COUNT(*) AS count FROM permission_decisions').get()).toEqual({
      count: 10000,
    });
    expect(
      db.prepare('SELECT request_id FROM permission_decisions ORDER BY rowid LIMIT 1').get(),
    ).toEqual({ request_id: '2' });
    db.prepare("UPDATE permission_decisions SET decided_at = ? WHERE request_id = '2'").run(
      expired,
    );
    closeDatabase();

    expect(
      openWorkspace().prepare('SELECT COUNT(*) AS count FROM permission_decisions').get(),
    ).toEqual({
      count: 9999,
    });
  });

  it('rejects a database from a newer version without clearing its data', () => {
    const root = freshRoot();
    const db = new Database(join(root, 'nisyro.db'));
    db.exec('CREATE TABLE sample (value TEXT)');
    db.exec("INSERT INTO sample VALUES ('keep')");
    db.pragma(`user_version = ${SCHEMA_VERSION + 1}`);
    db.close();
    expect(() => openWorkspace()).toThrow('数据库格式不受支持');
    const stored = new Database(join(root, 'nisyro.db'));
    expect(stored.prepare('SELECT value FROM sample').get()).toEqual({ value: 'keep' });
    stored.close();
  });
});
