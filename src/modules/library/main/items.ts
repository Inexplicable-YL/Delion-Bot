import { t as i18nT } from '../../../core/protocol/i18n';
import { existsSync, realpathSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { generalSessions, preloadPi } from '../../../core/agent/session/store';
import { hostPorts } from '../../../core/ports';
import { hiddenWorkspaceNames } from '../../../core/protocol/files';
import type { LibraryItem, LibrarySource } from '../contract';
import { replyImagePaths } from './reply-images';

const SESSION_FILE_LIMIT = 2000;
const skippedDirectories = new Set(['node_modules', '.venv', 'venv', '__pycache__']);

const servedPaths = new Set<string>();

const comparable = (path: string) => {
  const resolved = resolve(path);
  const actual = existsSync(resolved) ? realpathSync.native(resolved) : resolved;
  return process.platform === 'win32' ? actual.toLowerCase() : actual;
};

async function filesUnder(root: string): Promise<string[]> {
  const found: string[] = [];
  const pending = [root];
  while (pending.length && found.length < SESSION_FILE_LIMIT) {
    const directory = pending.pop()!;
    let children;
    try {
      children = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) continue;
      throw error;
    }
    for (const child of children) {
      if (hiddenWorkspaceNames.has(child.name) || skippedDirectories.has(child.name)) continue;
      const path = join(directory, child.name);
      if (child.isDirectory()) pending.push(path);
      else if (child.isFile()) found.push(path);
    }
  }
  return found;
}

async function itemOf(
  path: string,
  root: string,
  source: LibrarySource,
  session: { id: string; title: string },
): Promise<LibraryItem | null> {
  const stats = await stat(path).catch(() => null);
  if (!stats?.isFile()) return null;
  return {
    path,
    name: basename(path),
    folder: relative(root, dirname(path)).split(sep).filter(Boolean).join('/'),
    size: stats.size,
    modifiedAt: stats.mtime.toISOString(),
    createdAt: stats.birthtime.toISOString(),
    source,
    sessionId: session.id,
    sessionTitle: session.title || i18nT('library.new_chat'),
  };
}

async function sessionItems(storage: string, session: { id: string; title: string }) {
  const share = join(storage, 'chat-share', session.id);
  const uploads = join(storage, 'chat-sessions', session.id, 'uploads');
  const [shared, uploaded] = await Promise.all([filesUnder(share), filesUnder(uploads)]);
  const listed = new Set([...shared, ...uploaded].map(comparable));
  const replied = replyImagePaths(session.id).filter((path) => !listed.has(comparable(path)));
  const items = await Promise.all([
    ...shared.map((path) => itemOf(path, share, 'share', session)),
    ...uploaded.map((path) => itemOf(path, uploads, 'upload', session)),
    ...replied.map((path) => itemOf(path, dirname(path), 'reply', session)),
  ]);
  return items.filter((item) => item !== null);
}

export async function listLibraryItems(): Promise<LibraryItem[]> {
  await preloadPi();
  const storage = hostPorts().paths.storage();
  const groups = await Promise.all(
    generalSessions().map((session) => sessionItems(storage, session)),
  );
  const items = groups.flat().sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
  servedPaths.clear();
  for (const item of items) servedPaths.add(comparable(item.path));
  return items;
}

export function isLibraryPath(path: string): boolean {
  return servedPaths.has(comparable(path));
}
