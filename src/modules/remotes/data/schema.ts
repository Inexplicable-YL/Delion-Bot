import type { Schema } from '../../../core/ports';

export const remotesSchema: Schema = {
  tables: [
    `CREATE TABLE IF NOT EXISTS remotes (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      host TEXT NOT NULL,
      port INTEGER,
      key_path TEXT,
      remember_password INTEGER,
      created_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_remotes_host ON remotes(host, port)`,
  ],
  migrations: {
    '20261222-ssh-password': (db) => {
      db.exec('ALTER TABLE remotes ADD COLUMN remember_password INTEGER');
    },
  },
};
