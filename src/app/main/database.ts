import Database from 'better-sqlite3';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { coreSchema, prunePermissionDecisions } from '../../core/data/schema';
import type { MigrationStatus } from '../../core/data/diagnostics/runtime';
import { hostPorts, type Schema } from '../../core/ports';
import type { ModuleDefinition } from '../module';
import { t } from '../../core/protocol/i18n';

let database: Database.Database | null = null;
let openedModules: readonly ModuleDefinition[] = [];

const hostSchema: Schema = {
  tables: [
    `CREATE TABLE IF NOT EXISTS workspace_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  ],
};

export const SCHEMA_VERSION = 1;

const baseline = 'baseline';

type Owner = Schema & { owner: string };

function schemaOwners(modules: readonly ModuleDefinition[]): Owner[] {
  return [
    { owner: 'app', ...hostSchema },
    { owner: 'core', ...coreSchema },
    ...modules.flatMap((module) => (module.schema ? [{ owner: module.id, ...module.schema }] : [])),
  ];
}

export function openDatabase(modules: readonly ModuleDefinition[]): Database.Database {
  closeDatabase();
  const dir = hostPorts().paths.userData();
  mkdirSync(dir, { recursive: true });
  const db = new Database(join(dir, 'nisyro.db'));
  try {
    const version = db.pragma('user_version', { simple: true }) as number;
    if (version > SCHEMA_VERSION) throw new Error(t('main.the_database_format_is'));
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = OFF');
    const owners = schemaOwners(modules);

    db.transaction(() => {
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

export function migrationStatus(): MigrationStatus {
  const rows = getDatabase()
    .prepare('SELECT module, name, applied_at FROM schema_migrations')
    .all() as { module: string; name: string; applied_at: string }[];
  const applied = new Set(rows.map(({ module, name }) => `${module}/${name}`));
  const expected = new Set(
    schemaOwners(openedModules).flatMap(({ owner, migrations }) =>
      [baseline, ...Object.keys(migrations ?? {})].map((name) => `${owner}/${name}`),
    ),
  );
  return {
    applied: applied.size,
    expected: expected.size,
    missing: [...expected].filter((name) => !applied.has(name)),
    unknown: [...applied].filter((name) => !expected.has(name)),
    lastAppliedAt:
      rows
        .map(({ applied_at }) => applied_at)
        .sort()
        .at(-1) ?? null,
  };
}

export function closeDatabase(): void {
  database?.close();
  database = null;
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
    throw new Error(t('main.the_database_was_created'));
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
