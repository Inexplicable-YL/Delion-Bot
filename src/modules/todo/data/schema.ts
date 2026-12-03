import type { Schema } from '../../../core/ports';

export const todoSchema: Schema = {
  tables: [
    `CREATE TABLE IF NOT EXISTS todo_items (
      id TEXT PRIMARY KEY,
      data TEXT NOT NULL
    )`,
  ],
};
