import Database from 'better-sqlite3';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { coreSchema, prunePermissionDecisions } from '../../core/data/schema';
import { hostPorts, type Schema } from '../../core/ports';
import type { ModuleDefinition } from '../module';

let database: Database.Database | null = null;
let openedModules: readonly ModuleDefinition[] = [];

const hostSchema: Schema = {
  tables: [
    `CREATE TABLE IF NOT EXISTS workspace_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  ],
};

export const SCHEMA_VERSION = 4;

const baseline = 'baseline';

type Owner = Schema & { owner: string };

export function openDatabase(modules: readonly ModuleDefinition[]): Database.Database {
  closeDatabase();
  const dir = hostPorts().paths.userData();
  mkdirSync(dir, { recursive: true });
  const db = new Database(join(dir, 'delion.db'));
  try {
    const version = db.pragma('user_version', { simple: true }) as number;
    if (version > SCHEMA_VERSION)
      throw new Error('数据库格式不受支持，请使用当前版本创建的数据目录');
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = OFF');
    const owners: Owner[] = [
      { owner: 'app', ...hostSchema },
      { owner: 'core', ...coreSchema },
      ...modules.flatMap((module) =>
        module.schema ? [{ owner: module.id, ...module.schema }] : [],
      ),
    ];
    db.transaction(() => {
      if (version > 0 && version < SCHEMA_VERSION) upgradeLegacyShape(db, version);
      applySchemas(db, owners);
      db.pragma(`user_version = ${SCHEMA_VERSION}`);
    })();
    db.pragma('foreign_keys = ON');
    db.exec(prunePermissionDecisions);
  } catch (error) {
    db.close();
    throw error;
  }
  database = db;
  openedModules = modules;
  return db;
}

export function getDatabase(): Database.Database {
  database ??= openDatabase(openedModules);
  return database;
}

export function closeDatabase(): void {
  database?.close();
  database = null;
}

function upgradeLegacyShape(db: Database.Database, version: number): void {
  if (version === 1) {
    db.exec('ALTER TABLE sessions ADD COLUMN title_temporary INTEGER NOT NULL DEFAULT 0');
    db.exec("UPDATE sessions SET title_temporary=1 WHERE message_count=0 AND title='新对话'");
  }
  if (version < 3) {
    db.exec("DELETE FROM workspace_entries WHERE kind='source'");
    db.exec('ALTER TABLE workspace_entries DROP COLUMN source_id');
  }
}

function applySchemas(db: Database.Database, owners: Owner[]): void {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    module TEXT NOT NULL,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL,
    PRIMARY KEY (module, name)
  )`);
  const applied = db.prepare('SELECT module, name FROM schema_migrations').all() as {
    module: string;
    name: string;
  }[];
  const schemas = new Map(owners.map((schema) => [schema.owner, schema]));
  if (
    applied.some(
      ({ module, name }) =>
        name !== baseline && !Object.hasOwn(schemas.get(module)?.migrations ?? {}, name),
    )
  )
    throw new Error('数据库由更新版本的 Delion Bot 创建，请升级到最新版本');
  const record = db.prepare(
    'INSERT INTO schema_migrations (module, name, applied_at) VALUES (?, ?, ?)',
  );
  const now = new Date().toISOString();
  const pending: { owner: string; name: string; run: (db: Database.Database) => void }[] = [];
  for (const schema of owners) {
    const migrations = Object.entries(schema.migrations ?? {});
    const done = applied.filter((row) => row.module === schema.owner).map((row) => row.name);
    if (done.length === 0) {
      for (const statement of schema.tables) db.exec(statement);
      for (const name of [baseline, ...migrations.map(([name]) => name)])
        record.run(schema.owner, name, now);
      continue;
    }
    for (const [name, run] of migrations)
      if (!done.includes(name)) pending.push({ owner: schema.owner, name, run });
  }
  const order = (step: { owner: string; name: string }) =>
    `${step.name.slice(0, 8)} ${step.owner} ${step.name}`;
  pending.sort((a, b) => (order(a) < order(b) ? -1 : 1));
  for (const step of pending) {
    step.run(db);
    record.run(step.owner, step.name, now);
  }
}
