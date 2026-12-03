import type { Schema } from '../../../core/ports';

export const workspaceSchema: Schema = {
  tables: [
    `CREATE TABLE IF NOT EXISTS workspace_entries (
      id TEXT PRIMARY KEY,
      parent_id TEXT REFERENCES workspace_entries(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      local_path TEXT,
      remote_id TEXT REFERENCES remotes(id) ON DELETE RESTRICT,
      updated_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS workspace_parent ON workspace_entries(parent_id)`,
  ],
  migrations: {
    '20261203-drop-general-layout': (db) => {
      db.exec(`DELETE FROM workspace_settings WHERE key = 'layout:_general'`);
    },
  },
};
