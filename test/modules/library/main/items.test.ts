import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { Message } from '@earendil-works/pi-ai';

vi.mock('../../../../src/core/agent/model/providers', () => ({
  llmProviders: () => [],
  usableLlmProviders: () => [],
}));

import { loadPi } from '../../../../src/core/agent/pi';
import { coreSchema } from '../../../../src/core/data/schema';
import { hostPorts } from '../../../../src/core/ports';
import {
  emptySessionId,
  generalSessions,
  insertSession,
} from '../../../../src/core/agent/session/store';
import { isLibraryPath, listLibraryItems } from '../../../../src/modules/library/main/items';
import { uploadLibraryFiles } from '../../../../src/modules/library/main/upload';
import { workspaceSchema } from '../../../../src/modules/workspace/data/schema';
import { provideTestHostPorts } from '../../../core/host-mock';

const db = new Database(':memory:');
db.pragma('foreign_keys = OFF');
provideTestHostPorts({ database: () => db });

const write = (path: string, text = 'x') => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
};

const reply = (text: string) =>
  ({
    role: 'assistant',
    content: [{ type: 'text', text }],
    api: 'openai-completions',
    provider: 'nisyro',
    model: 'm',
    usage: {},
    stopReason: 'stop',
    timestamp: Date.now(),
  }) as unknown as Message;

beforeAll(() => {
  for (const table of [...coreSchema.tables, ...workspaceSchema.tables]) db.exec(table);
  db.exec('CREATE TABLE workspace_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
});

afterAll(() => db.close());

it('gathers shared files, uploads and reply images from active casual chats only', async () => {
  const storage = hostPorts().paths.storage();
  const chat = insertSession(null);
  db.prepare("UPDATE sessions SET title='调研', message_count=2 WHERE id=?").run(chat);
  const share = join(storage, 'chat-share', chat);
  const privacy = join(storage, 'chat-sessions', chat);
  write(join(share, 'report.md'));
  write(join(share, '研究', 'notes.md'));
  write(join(share, 'cover.png'));
  write(join(share, '.DS_Store'));
  write(join(privacy, 'uploads', 'brief.pdf'));
  write(join(privacy, 'chart.png'));
  write(join(privacy, 'scratch.py'));

  const { SessionManager } = await loadPi();
  const manager = SessionManager.create(privacy, join(storage, 'pi-sessions'));
  manager.appendMessage({ role: 'user', content: '画个图', timestamp: Date.now() });
  manager.appendMessage(
    reply(
      `![趋势](${join(privacy, 'chart.png')}) ![封面](${join(share, 'cover.png')}) ![网图](https://example.com/a.png) ![丢失](${join(privacy, 'missing.png')})`,
    ),
  );
  db.prepare('UPDATE sessions SET file=? WHERE id=?').run(manager.getSessionFile(), chat);

  const archived = insertSession(null);
  db.prepare('UPDATE sessions SET archived=1 WHERE id=?').run(archived);
  write(join(storage, 'chat-share', archived, 'old.md'));

  const items = await listLibraryItems();
  const report = items.find((item) => item.name === 'report.md')!;
  const stats = statSync(join(share, 'report.md'));
  expect(report.createdAt).toBe(stats.birthtime.toISOString());
  expect(report.modifiedAt).toBe(stats.mtime.toISOString());
  expect(report.size).toBe(stats.size);
  expect(
    items
      .map(({ name, source, folder, sessionTitle }) => ({ name, source, folder, sessionTitle }))
      .toSorted((a, b) => a.name.localeCompare(b.name)),
  ).toEqual([
    { name: 'brief.pdf', source: 'upload', folder: '', sessionTitle: '调研' },
    { name: 'chart.png', source: 'reply', folder: '', sessionTitle: '调研' },
    { name: 'cover.png', source: 'share', folder: '', sessionTitle: '调研' },
    { name: 'notes.md', source: 'share', folder: '研究', sessionTitle: '调研' },
    { name: 'report.md', source: 'share', folder: '', sessionTitle: '调研' },
  ]);
  expect(isLibraryPath(join(privacy, 'chart.png'))).toBe(true);
  expect(isLibraryPath(join(privacy, 'scratch.py'))).toBe(false);
});

it('does not reuse a blank casual chat that already holds shared files', () => {
  const storage = hostPorts().paths.storage();
  db.prepare('UPDATE sessions SET archived=1').run();
  const blank = insertSession(null);
  expect(emptySessionId(null)).toBe(blank);
  write(join(storage, 'chat-share', blank, '新笔记.md'));
  expect(emptySessionId(null)).toBeUndefined();
});

it.each([
  { kind: 'attachment', source: 'upload' },
  { kind: 'file', source: 'share' },
] as const)(
  'imports a library upload as $kind into a new casual chat',
  async ({ kind, source }) => {
    const storage = hostPorts().paths.storage();
    const first = join(storage, 'first.txt');
    const second = join(storage, 'second.txt');
    write(first, 'first');
    write(second, 'second');
    const pickFiles = vi.fn(async () => [first, second]);
    const desktop = hostPorts().desktop;
    provideTestHostPorts({
      database: () => db,
      workspaceClient: () => ({}),
      desktop: { ...desktop, pickFiles },
    });
    try {
      const blank = insertSession(null);
      const sessions = generalSessions();
      pickFiles.mockResolvedValueOnce([]);
      expect(await uploadLibraryFiles(kind)).toBeNull();
      expect(generalSessions()).toEqual(sessions);

      const result = await uploadLibraryFiles(kind);
      expect(result).not.toBeNull();
      const { sessionId, paths } = result!;
      const directory =
        kind === 'attachment'
          ? join(storage, 'chat-sessions', sessionId, 'uploads')
          : join(storage, 'chat-share', sessionId);
      expect(paths).toEqual([join(directory, 'first.txt'), join(directory, 'second.txt')]);
      expect(paths.map((path) => readFileSync(path, 'utf8'))).toEqual(['first', 'second']);
      const items = (await listLibraryItems()).filter((item) => item.sessionId === sessionId);
      expect(items).toHaveLength(2);
      for (const path of paths) {
        expect(items).toContainEqual(
          expect.objectContaining({ path, source, sessionTitle: '新会话' }),
        );
      }
      db.prepare('UPDATE sessions SET archived=1 WHERE id=?').run(blank);
      expect(emptySessionId(null)).toBeUndefined();
    } finally {
      provideTestHostPorts({ database: () => db });
    }
  },
);
