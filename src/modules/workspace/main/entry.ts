import { t as i18nT } from '../../../core/protocol/i18n';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { statSync } from 'node:fs';
import { hostPorts } from '../../../core/ports';
import { LocalizedError } from '../../../core/errors';
import { chatShareDirectory } from '../../../core/agent/session/store';
import { workspaceEntryIdSchema, type WorkspaceEntry } from '../contract';
import { idSchema, entryColumns } from './fields';
import { remoteProjectOf } from '../../remotes';

export function entryLocalPath(item: WorkspaceEntry): string {
  if (item.path) return item.path;
  const stored = hostPorts()
    .database()
    .prepare('SELECT local_path AS path FROM workspace_entries WHERE id=?')
    .get(item.id) as { path: string | null };
  if (!stored.path)
    throw new LocalizedError('The file does not exist.', i18nT('workspace.file_does_not_exist'));
  return stored.path;
}

export function entry(id: string): WorkspaceEntry {
  workspaceEntryIdSchema.parse(id);
  if (isAbsolute(id)) {
    if (remoteProjectOf(id))
      throw new LocalizedError(
        'Remote entries are accessed through the remote interface; no local file exists.',
        i18nT('workspace.please_access_remote_entries'),
      );
    const stored = hostPorts()
      .database()
      .prepare(
        `SELECT ${entryColumns}, local_path AS path FROM workspace_entries WHERE local_path=? AND remote_id IS NULL`,
      )
      .get(resolve(id)) as WorkspaceEntry | undefined;
    return fileEntry(resolve(id), stored?.parentId ?? null, stored);
  }
  const item = hostPorts()
    .database()
    .prepare(`SELECT ${entryColumns}, local_path AS path FROM workspace_entries WHERE id=?`)
    .get(id) as WorkspaceEntry | undefined;
  if (!item)
    throw new LocalizedError(
      'The content does not exist.',
      i18nT('workspace.content_does_not_exist'),
    );
  return item;
}

export function fileEntry(
  path: string,
  parentId: string | null = null,
  stored?: WorkspaceEntry,
): WorkspaceEntry {
  let stats = statSync(path, { throwIfNoEntry: false });
  if (!stats) {
    const { paths, database } = hostPorts();
    const sessionId = relative(join(paths.storage(), 'chat-share'), path);
    if (
      idSchema.safeParse(sessionId).success &&
      database()
        .prepare('SELECT 1 FROM sessions WHERE id=? AND project_id IS NULL AND parent_id IS NULL')
        .get(sessionId)
    )
      chatShareDirectory(sessionId);
    stats = statSync(path);
  }
  if (!stats.isDirectory() && !stats.isFile())
    throw new LocalizedError(
      'The entry is not an ordinary file.',
      i18nT('workspace.entry_is_not_an'),
    );
  return {
    id: stored?.id ?? path,
    parentId,
    name: basename(path),
    kind: stats.isDirectory() ? (stored?.kind ?? 'folder') : 'file',
    path,
    updatedAt: stats.mtime.toISOString(),
  };
}
