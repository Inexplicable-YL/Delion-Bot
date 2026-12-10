import type { Schema } from '../../../core/ports';

export const scheduleSchema: Schema = {
  tables: [
    `CREATE TABLE IF NOT EXISTS schedule_tasks (
      id TEXT PRIMARY KEY,
      next_at TEXT,
      data TEXT NOT NULL
    )`,
    'CREATE INDEX IF NOT EXISTS schedule_tasks_due ON schedule_tasks(next_at) WHERE next_at IS NOT NULL',
    `CREATE TABLE IF NOT EXISTS schedule_deliveries (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES schedule_tasks(id) ON DELETE CASCADE,
      started_at TEXT NOT NULL,
      pending INTEGER NOT NULL,
      data TEXT NOT NULL
    )`,
    'CREATE INDEX IF NOT EXISTS schedule_deliveries_history ON schedule_deliveries(task_id, started_at DESC)',
    'CREATE INDEX IF NOT EXISTS schedule_deliveries_pending ON schedule_deliveries(pending) WHERE pending = 1',
  ],
};
