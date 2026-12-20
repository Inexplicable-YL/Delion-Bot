import { t as i18nT } from '../../../core/protocol/i18n';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { cp } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { hostPorts } from '../../../core/ports';
import { LocalizedError } from '../../../core/errors';
import { deleteSession } from '../../../core/agent/session/commands';
import { invalidateSessions } from '../../../core/agent/session/run';
import { deleteProjectHistory } from '../../../core/agent/files/project-history';
import { availablePath, diskName } from './disk-name';
import { localFileFormat } from './files';
import { entry, entryLocalPath, fileEntry } from './entry';
import { entryColumns, nameSchema } from './fields';
import { remoteProjectOf } from '../../remotes';
import {
  containerPath,
  managedPath,
  prepareStorage,
  finishMove,
  type PendingMove,
} from './storage';
import { carryNoteAssets } from './documents';
import { userFileWrite } from './user-write';
import {
  workspaceEntryIdSchema,
  type WorkspaceCreateInput,
  type WorkspaceEntry,
  type WorkspaceEntryUpdate,
} from '../contract';

function checkParent(parentId: string | null, movingId?: string) {
  if (parentId && movingId) {
    const from = entryLocalPath(entry(movingId));
    const target = entryLocalPath(entry(parentId));
    const suffix = relative(from, target);
    if (!suffix || (!isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith(`..${sep}`)))
      throw new LocalizedError(
        'An entry cannot be moved into itself or its own folder.',
        i18nT('workspace.cannot_move_into_itself'),
      );
  }
  const seen = new Set<string>();
  let current = parentId;
  while (current) {
    if (current === movingId || seen.has(current))
      throw new LocalizedError(
        'An entry cannot be moved into itself or its own folder.',
        i18nT('workspace.cannot_move_into_itself'),
      );
    seen.add(current);
    const parent = entry(current);
    if (parent.kind !== 'folder' && parent.kind !== 'project')
      throw new LocalizedError(
        'Choose a folder or project.',
        i18nT('workspace.please_select_a_folder_2'),
      );
    current = parent.parentId;
  }
}

function createAtPath(
  parentId: string | null,
  name: string,
  kind: 'folder' | 'file',
  text?: string,
): WorkspaceEntry {
  const folder = kind === 'folder' || /[\\/]$/.test(name);
  const segments = name.split(/[\\/]+/).filter(Boolean);
  if (!segments.length)
    throw new LocalizedError('Enter a name.', i18nT('workspace.please_enter_name'));
  if (segments.some((segment) => segment === '.' || segment === '..'))
    throw new LocalizedError(
      'The name cannot contain "." or ".." path segments.',
      i18nT('workspace.name_cannot_contain_or'),
    );
  let directory = containerPath(parentId);
  let parent = parentId;
  for (const segment of segments.slice(0, -1)) {
    directory = join(directory, diskName(segment));
    const stats = statSync(directory, { throwIfNoEntry: false });
    if (stats && !stats.isDirectory())
      throw new LocalizedError(
        `"${segment}" already exists and is not a folder.`,
        i18nT('workspace.already_exists_and_is', {
          value0: segment,
        }),
      );
    if (!stats) mkdirSync(directory);
    parent = directory;
  }
  const path = join(directory, diskName(segments.at(-1)!));
  if (existsSync(path))
    throw new LocalizedError(
      `"${basename(path)}" already exists.`,
      i18nT('workspace.already_exists', { value0: basename(path) }),
    );
  userFileWrite(
    [path],
    () => (folder ? mkdirSync(path) : writeFileSync(path, text ?? '', { flag: 'wx' })),
    'workspace',
  );
  return fileEntry(path, parent);
}

export function createWorkspaceEntry(input: WorkspaceCreateInput): WorkspaceEntry {
  const parsed = z
    .object({
      parentId: workspaceEntryIdSchema.nullable(),
      name: nameSchema,
      kind: z.enum(['folder', 'project', 'file']),
      text: z.string().max(2_000_000).optional(),
    })
    .parse(input);
  checkParent(parsed.parentId);
  prepareStorage();
  if (parsed.parentId && remoteProjectOf(parsed.parentId))
    throw new LocalizedError(
      'Creating files and folders in remote projects is not supported yet.',
      i18nT('workspace.new_files_and_folders'),
    );
  if (parsed.kind === 'folder' || parsed.kind === 'file')
    return createAtPath(parsed.parentId, parsed.name, parsed.kind, parsed.text);
  const db = hostPorts().database();
  const id = randomUUID();
  const path = availablePath(containerPath(parsed.parentId), parsed.name, true);
  parsed.name = basename(path);
  mkdirSync(path);
  db.prepare(
    `INSERT INTO workspace_entries (id, parent_id, name, kind, local_path, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    parsed.parentId && !isAbsolute(parsed.parentId) ? parsed.parentId : null,
    parsed.name,
    parsed.kind,
    path,
    new Date().toISOString(),
  );
  return entry(id);
}

export function linkProjectFolder(path: unknown): WorkspaceEntry {
  const resolved = resolve(z.string().min(1).max(32_767).parse(path));
  prepareStorage();
  if (!statSync(resolved, { throwIfNoEntry: false })?.isDirectory())
    throw new LocalizedError('Choose a folder.', i18nT('workspace.please_select_a_folder'));
  if (resolved === resolve(containerPath(null)))
    throw new LocalizedError(
      'This is the Nisyro workspace directory itself. Create projects inside it.',
      i18nT('workspace.this_is_nisyro_s'),
    );
  const db = hostPorts().database();
  const existing = db
    .prepare(
      `SELECT ${entryColumns}, local_path AS path FROM workspace_entries WHERE local_path=? AND kind='project' AND remote_id IS NULL`,
    )
    .get(resolved) as WorkspaceEntry | undefined;
  if (existing) return existing;
  const id = randomUUID();
  db.prepare(
    `INSERT INTO workspace_entries (id, parent_id, name, kind, local_path, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(id, null, basename(resolved) || resolved, 'project', resolved, new Date().toISOString());
  return entry(id);
}

export function projectDirectory(id: unknown): string {
  const projectId = workspaceEntryIdSchema.parse(id);
  prepareStorage();
  const item = entry(projectId);
  if (item.kind !== 'project')
    throw new LocalizedError(
      'Only projects can use this entry point.',
      i18nT('workspace.only_projects_can_use'),
    );
  if (remoteProjectOf(projectId))
    throw new LocalizedError(
      'Remote projects have no local directory.',
      i18nT('workspace.the_remote_project_has'),
    );
  const path = entryLocalPath(item);
  if (!statSync(path).isDirectory())
    throw new LocalizedError(
      'The project directory does not exist.',
      i18nT('workspace.project_directory_does_not'),
    );
  return path;
}

export function projectLocation(
  id: unknown,
): { kind: 'local'; path: string } | { kind: 'remote'; remoteId: string; path: string } {
  const projectId = workspaceEntryIdSchema.parse(id);
  const root = remoteProjectOf(projectId);
  if (root) return { kind: 'remote', remoteId: root.remoteId, path: root.path };
  return { kind: 'local', path: projectDirectory(projectId) };
}

export function updateWorkspaceEntry(id: string, input: unknown): WorkspaceEntryUpdate {
  prepareStorage();
  const parsed = z
    .object({
      name: nameSchema.optional(),
      parentId: workspaceEntryIdSchema.nullable().optional(),
      kind: z.enum(['folder', 'project']).optional(),
    })
    .strict()
    .parse(input);
  const current = entry(id);
  if (remoteProjectOf(id)) {
    if (parsed.parentId !== undefined || parsed.kind)
      throw new LocalizedError(
        'Remote projects cannot be moved.',
        i18nT('workspace.remote_projects_cannot_be'),
      );
    if (parsed.name !== undefined)
      hostPorts()
        .database()
        .prepare('UPDATE workspace_entries SET name=?, updated_at=? WHERE id=?')
        .run(parsed.name, new Date().toISOString(), id);
    return { id };
  }
  if (parsed.parentId !== undefined) checkParent(parsed.parentId, id);
  if (parsed.kind && current.kind !== 'folder' && current.kind !== 'project')
    throw new LocalizedError(
      'Only folders can become projects.',
      i18nT('workspace.only_folders_can_be'),
    );
  if (parsed.kind === 'folder' && current.kind === 'project') assertNoChildProjects(current.id);
  const from = managedPath(current)!;
  let name = parsed.name ?? current.name;
  if (current.kind === 'file' && parsed.name !== undefined && !extname(diskName(name)))
    name = `${diskName(name)}${extname(from)}`;
  const parentId = parsed.parentId === undefined ? current.parentId : parsed.parentId;
  let to = from;
  if (name !== current.name || parsed.parentId !== undefined) {
    const parent = parsed.parentId === undefined ? dirname(from) : containerPath(parentId);
    to = availablePath(parent, name, statSync(from).isDirectory());
    if (parent === dirname(from) && name === current.name) to = from;
    const move: PendingMove = {
      from,
      to,
      id,
      name,
      parentId: parentId && !isAbsolute(parentId) ? parentId : null,
      kind: parsed.kind ?? current.kind,
    };
    hostPorts()
      .database()
      .prepare("INSERT OR REPLACE INTO workspace_settings VALUES ('storage-move', ?)")
      .run(JSON.stringify(move));
    try {
      const noteText =
        current.kind === 'file' && localFileFormat(from) === 'markdown' ? readNoteText(from) : null;
      if (from !== to)
        userFileWrite(
          [from, to],
          () => renameSync(from, to),
          dirname(from) === dirname(to) ? 'rename' : 'move',
        );
      if (noteText !== null) carryNoteAssets(from, to, noteText);
    } catch (error) {
      hostPorts()
        .database()
        .prepare("DELETE FROM workspace_settings WHERE key='storage-move'")
        .run();
      throw error;
    }
    finishMove(move);
  }
  if (!isAbsolute(id))
    hostPorts()
      .database()
      .prepare('UPDATE workspace_entries SET name=?, parent_id=?, kind=?, updated_at=? WHERE id=?')
      .run(
        name,
        parentId && !isAbsolute(parentId) ? parentId : null,
        parsed.kind ?? current.kind,
        new Date().toISOString(),
        id,
      );
  let nextId = isAbsolute(id) ? to : id;
  if (parsed.kind === 'project' && current.kind === 'folder') {
    if (isAbsolute(current.id)) {
      nextId = linkProjectFolder(to).id;
    } else {
      nextId = current.id;
      hostPorts()
        .database()
        .prepare("UPDATE workspace_entries SET kind='project' WHERE id=?")
        .run(nextId);
    }
  } else if (parsed.kind === 'folder' && current.kind === 'project') {
    hostPorts().database().prepare('DELETE FROM workspace_entries WHERE id=?').run(current.id);
    nextId = to;
  }
  return { id: nextId, ...(from !== to ? { fromPath: from, toPath: to } : {}) };
}

export async function copyFolder(id: string, parentId: string | null) {
  checkParent(parentId);
  const source = entryLocalPath(entry(id));
  const target = availablePath(containerPath(parentId), basename(source), true);
  await userFileWrite(
    [target],
    () => cp(source, target, { recursive: true, force: false, errorOnExist: true }),
    'workspace',
  );
}

export function importWorkspaceFiles(parentId: string | null, paths: string[]): WorkspaceEntry[] {
  checkParent(parentId);
  if (parentId && remoteProjectOf(parentId))
    throw new LocalizedError(
      'Importing local files into remote projects is not supported yet. Upload them by dragging onto the remote directory.',
      i18nT('workspace.importing_local_files_into'),
    );
  prepareStorage();
  const imported: { id: string; name: string; path: string }[] = [];
  try {
    for (const source of paths) {
      const path = availablePath(containerPath(parentId), basename(source), false);
      userFileWrite([path], () => copyFileSync(source, path, constants.COPYFILE_EXCL), 'workspace');
      imported.push({ id: randomUUID(), name: basename(path), path });
    }
    return imported.map((item) => fileEntry(item.path, parentId));
  } catch (error) {
    for (const item of imported)
      if (existsSync(item.path)) userFileWrite([item.path], () => unlinkSync(item.path));
    throw error;
  }
}

function readNoteText(path: string): string {
  const fd = openSync(path, 'r');
  try {
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

function assertNoChildProjects(projectId: string): void {
  const children = hostPorts()
    .database()
    .prepare("SELECT name FROM workspace_entries WHERE parent_id=? AND kind='project'")
    .all(projectId) as { name: string }[];
  if (children.length)
    throw new LocalizedError(
      `This project contains other projects (${children.map((child) => child.name).join(', ')}). Remove them first.`,
      i18nT('workspace.there_are_items_under', {
        value0: children.map((child) => child.name).join('、'),
      }),
    );
}

export async function removeWorkspaceEntry(value: unknown): Promise<void> {
  const id = workspaceEntryIdSchema.parse(value);
  const item = entry(id);
  if (item.kind === 'project') {
    assertNoChildProjects(item.id);
    const ids = hostPorts()
      .database()
      .prepare('SELECT id FROM sessions WHERE project_id=? AND parent_id IS NULL')
      .all(item.id) as { id: string }[];
    for (const row of ids) await deleteSession(row.id);
    invalidateSessions();
    hostPorts().database().prepare('DELETE FROM workspace_entries WHERE id=?').run(item.id);
    await deleteProjectHistory(item.id);
    return;
  }
  const path = entryLocalPath(item);
  await userFileWrite([path], () => hostPorts().desktop.trash(path), 'workspace');
}
