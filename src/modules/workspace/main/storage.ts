import { t as i18nT } from '../../../core/protocol/i18n';
import { join, isAbsolute, relative, sep } from 'node:path';
import { existsSync, mkdirSync } from 'node:fs';
import { hostPorts } from '../../../core/ports';
import { LocalizedError } from '../../../core/errors';
import type { WorkspaceEntry } from '../contract';
import { entry } from './entry';

export function setting(key: string): string | null {
  return (
    (
      hostPorts()
        .database()
        .prepare('SELECT value FROM workspace_settings WHERE key=?')
        .get(key) as { value: string } | undefined
    )?.value ?? null
  );
}

export function workspaceRootDirectory(): string {
  const root = join(hostPorts().paths.storage(), 'workspace');
  mkdirSync(root, { recursive: true });
  return root;
}

export function managedPath(item: WorkspaceEntry): string | null {
  if (item.path) return item.path;
  if (item.kind !== 'project') return null;
  const stored = hostPorts()
    .database()
    .prepare('SELECT local_path AS path FROM workspace_entries WHERE id=?')
    .get(item.id) as { path: string | null };
  return stored.path;
}

export function containerPath(parentId: string | null): string {
  return parentId ? managedPath(entry(parentId))! : workspaceRootDirectory();
}

function rewriteStoredPaths(from: string, to: string) {
  const db = hostPorts().database();
  const relocate = (path: string) => {
    const suffix = relative(from, path);
    return !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith(`..${sep}`)
      ? join(to, suffix)
      : path;
  };
  const entries = db
    .prepare('SELECT id, local_path AS path FROM workspace_entries WHERE local_path IS NOT NULL')
    .all() as { id: string; path: string }[];
  for (const item of entries) {
    const path = relocate(item.path);
    if (path !== item.path)
      db.prepare('UPDATE workspace_entries SET local_path=? WHERE id=?').run(path, item.id);
  }
}

export type PendingMove = {
  from: string;
  to: string;
  id: string;
  name: string;
  parentId: string | null;
  kind: string;
};

export function finishMove(move: PendingMove) {
  const db = hostPorts().database();
  db.transaction(() => {
    rewriteStoredPaths(move.from, move.to);
    db.prepare(
      'UPDATE workspace_entries SET name=?, parent_id=?, kind=?, updated_at=? WHERE id=?',
    ).run(move.name, move.parentId, move.kind, new Date().toISOString(), move.id);
    db.prepare("DELETE FROM workspace_settings WHERE key='storage-move'").run();
  })();
}

export function prepareStorage() {
  const pending = setting('storage-move');
  if (pending) {
    const move: PendingMove = JSON.parse(pending);
    if (!existsSync(move.from) && existsSync(move.to)) finishMove(move);
    else if (existsSync(move.from) && !existsSync(move.to))
      hostPorts()
        .database()
        .prepare("DELETE FROM workspace_settings WHERE key='storage-move'")
        .run();
    else
      throw new LocalizedError(
        'A file move has not been restored. Check the source and destination paths before changing files again.',
        i18nT('workspace.the_file_movement_has'),
      );
  }
}
