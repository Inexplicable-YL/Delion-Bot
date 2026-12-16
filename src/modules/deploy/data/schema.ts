import type { Schema } from '../../../core/ports';

export const deploySchema: Schema = {
  tables: [
    `CREATE TABLE IF NOT EXISTS deployed_sites (
      id TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      name TEXT NOT NULL,
      project_ref TEXT NOT NULL,
      url TEXT NOT NULL,
      custom_domain TEXT,
      workspace_dir TEXT NOT NULL,
      project_id TEXT,
      session_id TEXT,
      last_state TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (provider, project_ref)
    )`,
  ],
};
