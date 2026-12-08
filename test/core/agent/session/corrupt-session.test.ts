import Database from 'better-sqlite3';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

const root = mkdtempSync(join(tmpdir(), 'delion-corrupt-session-'));
const state = vi.hoisted(() => ({ db: null as Database.Database | null }));

vi.mock('electron', () => ({ app: { getPath: () => root }, shell: {} }));

import { provideTestHostPorts } from '../../host-mock';
import { openSession } from '../../../../src/core/agent/session/commands';
import {
  insertSession,
  preloadPi,
  storeSessionFile,
} from '../../../../src/core/agent/session/store';

beforeAll(async () => {
  state.db = new Database(':memory:');
  state.db.exec(`
    CREATE TABLE sessions (id TEXT PRIMARY KEY, project_id TEXT, cwd TEXT, file TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '新对话', title_temporary INTEGER NOT NULL DEFAULT 0,
      message_count INTEGER NOT NULL DEFAULT 0,
      archived INTEGER NOT NULL DEFAULT 0, pinned INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      provider_id TEXT, model TEXT, effort TEXT, parent_id TEXT);
    CREATE TABLE workspace_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  provideTestHostPorts({
    paths: { userData: () => root, storage: () => join(root, 'Delion Bot') },
    database: () => state.db!,
  });
  await preloadPi();
});

afterAll(() => {
  state.db?.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

it('an unreadable session record surfaces as an error instead of an empty conversation', () => {
  const id = insertSession(null);
  const file = join(root, 'broken.jsonl');
  writeFileSync(file, '{"type":"session"');
  storeSessionFile(id, file);
  expect(() => openSession(id)).toThrow(/无法读取会话记录/);
});
