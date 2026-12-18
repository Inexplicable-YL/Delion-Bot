import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import { openProjectWindow } from '../../../../src/core/agent/files/project-capture';
import { coreSchema } from '../../../../src/core/data/schema';
import { hostPorts } from '../../../../src/core/ports';
import { projectFileSessions } from '../../../../src/modules/chat/main/project-file-sessions';
import { provideTestHostPorts } from '../../../core/host-mock';

it('selects by open tabs, local edits, activity and a manual choice', async () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = OFF');
  const projectId = randomUUID();
  const root = join(hostPorts().paths.storage(), projectId);
  mkdirSync(root);
  provideTestHostPorts({
    database: () => db,
    projects: {
      find: (id) => (id === projectId ? { name: 'Demo', path: root } : null),
      local: () => [{ id: projectId, name: 'Demo', path: root }],
      remoteOf: () => null,
    },
  });
  try {
    for (const table of coreSchema.tables) db.exec(table);
    db.exec('CREATE TABLE workspace_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    const addSession = (title: string, updatedAt: string, parentId: string | null = null) => {
      const id = randomUUID();
      db.prepare(
        "INSERT INTO sessions (id, project_id, file, title, created_at, updated_at, parent_id) VALUES (?, ?, '', ?, ?, ?, ?)",
      ).run(id, projectId, title, updatedAt, updatedAt, parentId);
      return id;
    };
    const older = addSession('Earlier chat', '2026-11-29T01:00:00Z');
    const active = addSession('Latest active chat', '2026-11-29T03:00:00Z');
    const historical = addSession('Closed chat', '2026-11-29T02:00:00Z');
    const other = addSession('Other project chat', '2026-11-29T04:00:00Z');
    db.prepare('UPDATE sessions SET message_count = 1 WHERE id = ?').run(other);
    const subagent = addSession('Editor subagent', '2026-11-29T02:00:00Z', historical);
    const path = join(root, 'draft.md');
    const untouched = join(root, 'untouched.md');
    writeFileSync(path, 'before');
    writeFileSync(untouched, 'untouched');
    const close = await openProjectWindow(projectId, {
      kind: 'agent',
      sessionId: subagent,
      turnId: randomUUID(),
    });
    writeFileSync(path, 'after');
    await close();

    const opened = [older, active];
    expect(await projectFileSessions({ projectId, path, opened: [] })).toEqual({
      sessionId: null,
      sessions: [{ id: other, title: 'Other project chat' }],
    });
    expect((await projectFileSessions({ projectId, path, opened: [older] })).sessionId).toBe(older);
    expect(await projectFileSessions({ projectId, path, opened })).toMatchObject({
      sessionId: historical,
      sessions: expect.arrayContaining([{ id: historical, title: 'Closed chat' }]),
    });
    expect((await projectFileSessions({ projectId, path: untouched, opened })).sessionId).toBe(
      active,
    );
    expect(
      (await projectFileSessions({ projectId, path, opened, selected: older })).sessionId,
    ).toBe(older);

    db.prepare('UPDATE sessions SET archived = 1 WHERE id = ?').run(historical);
    expect((await projectFileSessions({ projectId, path, opened })).sessionId).toBe(active);
  } finally {
    db.close();
  }
});
