import { t as i18nT } from '../../protocol/i18n';
import { createHash, randomBytes } from 'node:crypto';
import type { Stats } from 'node:fs';
import {
  chmod,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { FileChangeDetail } from '../../protocol/agent';
import { hostPorts } from '../../ports';
import { storedFileChange, type StoredFile } from './changes';
import type { AgentActor } from './chat-files';
import * as git from './project-git';

export const STORED_BYTE_LIMIT = 5 * 1024 * 1024;
const MERGE_IDLE_MS = 15_000;
const MERGE_MAX_MS = 30_000;
const skipped = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__']);
const uuid = /^[0-9a-f-]{36}$/i;

export type UserFileOperation = 'workspace' | 'rename' | 'move' | 'undo-redo';

export type ProjectChangeSource =
  | { kind: 'user'; operation?: UserFileOperation }
  | AgentActor
  | { kind: 'restore' }
  | { kind: 'revert'; turnIds: string[] };

interface Version {
  snapshot: string;
  hash: string;
  bytes: number;
  mode: number;
  stored: boolean;
}

interface Entry {
  id: string;
  timestamp: number;
  source: ProjectChangeSource;
  after: Version | null;
  name?: string;
  merged?: true;
}

export interface History {
  version: 1;
  resource: string;
  entries: Entry[];
}

export interface State {
  hash: string;
  bytes: number;
  mode: number;
  content: Buffer | null;
}

export type Before =
  | { kind: 'state'; state: State | null }
  | { kind: 'head'; head: string | null }
  | { kind: 'unknown' };

type ProjectVersionRef = { kind: 'local'; eventId: string } | { kind: 'git'; hash: string };

export interface Owner {
  histories?: Map<string, History>;
  repository?: { directory: string; value: git.GitRepository | null };
  head?: string | null;
  locks: Map<string, number>;
  mergeStarts: Map<string, number>;
  queue?: Promise<unknown>;
}

const owners = new Map<string, Owner>();
let onHistoryChange: (() => void) | undefined;

const workspace: ProjectChangeSource = { kind: 'user', operation: 'workspace' };
export const slash = (path: string) => path.split(sep).join('/');
const fingerprint = (content: Buffer) => createHash('sha256').update(content).digest('hex');
export const notFound = (error: NodeJS.ErrnoException) => {
  if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
  throw error;
};

function storeDirectory(projectId: string) {
  if (!uuid.test(projectId)) throw new Error(i18nT('core.invalid_project_id'));
  return join(hostPorts().paths.userData(), 'project-local-history', projectId);
}
export const resourceDirectory = (projectId: string, resource: string) =>
  join(storeDirectory(projectId), createHash('sha256').update(resource).digest('hex'));

export function projectDirectory(projectId: string): string {
  const { projects } = hostPorts();
  const directory = projects.find(projectId)?.path;
  if (!directory || projects.remoteOf(projectId))
    throw new Error(i18nT('core.project_directory_does_not'));
  return directory;
}

export const inside = (root: string, path: string) => {
  const offset = relative(root, path);
  return offset !== '' && offset !== '..' && !offset.startsWith(`..${sep}`) && !isAbsolute(offset);
};

export const tracked = (resource: string) =>
  !resource
    .split('/')
    .some(
      (part) =>
        !part ||
        part === '..' ||
        skipped.has(part) ||
        Array.from(part).some((character) => character < ' ' || character === '\x7f'),
    );

function resourceOf(directory: string, file: string): string {
  const absolute = resolve(file);
  if (!inside(directory, absolute)) throw new Error(i18nT('core.the_file_is_not'));
  const resource = slash(relative(directory, absolute));
  if (!tracked(resource)) throw new Error(i18nT('core.this_file_does_not'));
  return resource;
}

export function projectFileKey(file: string): { projectId: string; resource: string } | null {
  const absolute = resolve(file);
  const owner = hostPorts()
    .projects.local()
    .filter((project) => inside(project.path, absolute))
    .sort((left, right) => right.path.length - left.path.length)[0];
  if (!owner) return null;
  const resource = slash(relative(owner.path, absolute));
  return tracked(resource) ? { projectId: owner.id, resource } : null;
}

export async function projectFileEditors(projectId: string, path: string): Promise<string[]> {
  const key = isAbsolute(path) && projectFileKey(path);
  if (!key || key.projectId !== projectId) return [];
  return serialized(projectId, async (owner) => {
    const editors = new Set<string>();
    const entries = owner.histories?.get(key.resource)?.entries ?? [];
    for (const { source } of entries.toReversed())
      if (source.kind === 'agent') editors.add(source.sessionId);
    return [...editors];
  });
}

function ownerOf(projectId: string): Owner {
  let owner = owners.get(projectId);
  if (!owner) {
    owner = { locks: new Map(), mergeStarts: new Map() };
    owners.set(projectId, owner);
  }
  return owner;
}

export function serialized<T>(projectId: string, work: (owner: Owner) => Promise<T>): Promise<T> {
  const owner = ownerOf(projectId);
  const run = async () => {
    owner.histories ??= await loadHistories(projectId);
    return work(owner);
  };
  const next = (owner.queue ?? Promise.resolve()).then(run);
  const settled = next
    .catch(() => {})
    .finally(() => {
      if (owner.queue === settled) owner.queue = undefined;
    });
  owner.queue = settled;
  return next;
}

async function loadHistories(projectId: string): Promise<Map<string, History>> {
  const base = storeDirectory(projectId);
  const histories = new Map<string, History>();
  for (const name of (await readdir(base).catch(notFound)) ?? []) {
    const content = await readFile(join(base, name, 'entries.json'), 'utf8').catch(notFound);
    if (content === null) continue;
    const history = JSON.parse(content) as History;
    histories.set(history.resource, history);
  }
  return histories;
}

export async function repositoryOf(projectId: string, owner: Owner) {
  const directory = projectDirectory(projectId);
  if (owner.repository?.directory !== directory)
    owner.repository = { directory, value: await git.gitRepository(directory) };
  return owner.repository.value;
}

async function writeAtomic(file: string, content: string | Buffer) {
  await writeFile(file + '.tmp', content, { flush: true });
  await rename(file + '.tmp', file);
}

export async function saveHistory(
  projectId: string,
  owner: Owner,
  history: History,
  snapshots: ReadonlyMap<string, Buffer>,
) {
  const directory = resourceDirectory(projectId, history.resource);
  if (!history.entries.length) {
    await rm(directory, { recursive: true, force: true });
    owner.histories!.delete(history.resource);
    owner.mergeStarts.delete(history.resource);
  } else {
    await mkdir(directory, { recursive: true });
    for (const [snapshot, content] of snapshots)
      await writeAtomic(join(directory, snapshot), content);
    await writeAtomic(join(directory, 'entries.json'), JSON.stringify(history));
    owner.histories!.set(history.resource, history);
    const live = new Set(
      history.entries.flatMap(({ after }) => (after?.stored ? [after.snapshot] : [])),
    );
    for (const name of await readdir(directory))
      if (name !== 'entries.json' && !live.has(name))
        await rm(join(directory, name), { force: true });
  }
  onHistoryChange?.();
}

export function stateOf(info: Stats, content: Buffer | null): State {
  return {
    hash: content ? fingerprint(content) : `large:${info.size}:${info.mtimeMs}`,
    bytes: content?.length ?? info.size,
    mode: info.mode & 0o111 ? 0o755 : 0o644,
    content,
  };
}

export async function readState(file: string): Promise<State | null> {
  const info = await lstat(file).catch(notFound);
  if (!info?.isFile()) return null;
  return stateOf(info, info.size <= STORED_BYTE_LIMIT ? await readFile(file) : null);
}

export const sameState = (
  left: Pick<State, 'hash' | 'mode'> | null | undefined,
  right: Pick<State, 'hash' | 'mode'> | null | undefined,
) => (left?.hash ?? null) === (right?.hash ?? null) && (left?.mode ?? 0) === (right?.mode ?? 0);

export function versionFor(
  history: History,
  state: State,
  snapshots: Map<string, Buffer>,
): Version {
  const existing = history.entries.find(({ after }) => after?.hash === state.hash)?.after;
  const snapshot = existing?.snapshot ?? randomBytes(16).toString('hex');
  if (!existing && state.content) snapshots.set(snapshot, state.content);
  return {
    snapshot,
    hash: state.hash,
    bytes: state.bytes,
    mode: state.mode,
    stored: state.content !== null,
  };
}

export const newEntry = (
  timestamp: number,
  source: ProjectChangeSource,
  after: Version | null,
): Entry => ({ id: randomBytes(20).toString('hex'), timestamp, source, after });

async function matchesHead(
  directory: string,
  repository: git.GitRepository | null,
  resource: string,
  state: State | null,
) {
  if (!repository) return state === null;
  const path = repository.prefix + resource;
  const head = await git.gitHeadBlobId(directory, path);
  if (!state || !head) return !state && !head;
  if (!state.content) return true;
  return (await git.gitBlobId(repository.root, path, state.content)) === head;
}

async function headState(
  directory: string,
  repository: git.GitRepository,
  head: string,
  resource: string,
) {
  const file = await git.gitFileAt(directory, head, repository.prefix + resource);
  if (!file?.content) return null;
  return { hash: file.fingerprint, bytes: file.bytes, mode: file.mode, content: file.content };
}

export async function record(
  projectId: string,
  owner: Owner,
  resource: string,
  before: Before,
  after: State | null,
  source: ProjectChangeSource,
) {
  const now = Date.now();
  const history = owner.histories!.get(resource) ?? { version: 1, resource, entries: [] };
  const latest = history.entries.at(-1);
  if (latest && sameState(latest.after, after)) return;
  const directory = projectDirectory(projectId);
  const repository = await repositoryOf(projectId, owner);
  const snapshots = new Map<string, Buffer>();
  const entries = [...history.entries];
  let previous: Pick<State, 'hash' | 'mode'> | null | undefined = latest ? latest.after : undefined;
  let baseline: State | null | undefined;
  if (before.kind === 'state') {
    const known = latest
      ? sameState(latest.after, before.state)
      : await matchesHead(directory, repository, resource, before.state);
    if (!known && (before.state || latest)) baseline = before.state;
    previous = before.state;
  } else if (before.kind === 'head' && latest && repository && before.head) {
    baseline = await headState(directory, repository, before.head, resource);
    if (baseline && sameState(latest.after, baseline)) baseline = undefined;
    if (baseline) previous = baseline;
  }
  if (baseline !== undefined)
    entries.push(
      newEntry(now - 1, workspace, baseline && versionFor(history, baseline, snapshots)),
    );
  if (previous !== undefined && sameState(previous, after)) {
    if (baseline !== undefined)
      await saveHistory(projectId, owner, { ...history, entries }, snapshots);
    return;
  }
  const last = entries.at(-1);
  const started = owner.mergeStarts.get(resource);
  const merge =
    baseline === undefined &&
    last !== undefined &&
    last.name === undefined &&
    started !== undefined &&
    JSON.stringify(last.source) === JSON.stringify(source) &&
    now - last.timestamp < MERGE_IDLE_MS &&
    now - started < MERGE_MAX_MS;
  if (merge && entries.length > 1 && sameState(entries.at(-2)!.after, after)) {
    entries.pop();
    owner.mergeStarts.delete(resource);
  } else if (merge) {
    const version = after && versionFor(history, after, snapshots);
    entries[entries.length - 1] = { ...last, timestamp: now, after: version };
  } else {
    entries.push(newEntry(now, source, after && versionFor(history, after, snapshots)));
    owner.mergeStarts.set(resource, now);
  }
  await saveHistory(projectId, owner, { ...history, entries }, snapshots);
}

export function lock(projectId: string, resource: string) {
  const owner = ownerOf(projectId);
  owner.locks.set(resource, (owner.locks.get(resource) ?? 0) + 1);
  return () => {
    const count = owner.locks.get(resource)! - 1;
    if (count) owner.locks.set(resource, count);
    else owner.locks.delete(resource);
  };
}

export const locked = (owner: Owner, resource: string) =>
  [...owner.locks.keys()].some((key) => resource === key || resource.startsWith(`${key}/`));

export const logFailure = (error: unknown) =>
  console.error(i18nT('core.failed_to_record_project'), error);

export async function prune(projectId: string, owner: Owner) {
  const repository = await repositoryOf(projectId, owner);
  if (!repository) return;
  const directory = projectDirectory(projectId);
  const head = await git.gitHead(directory);
  if (head === owner.head) return;
  owner.head = head;
  const histories = [...owner.histories!.values()];
  if (!head || !histories.length) return;
  const oldest = Math.min(...histories.map(({ entries }) => entries[0]!.timestamp));
  const committed = await git.gitLastCommitTimes(directory, repository, oldest);
  for (const history of histories) {
    const time = committed.get(history.resource);
    if (time === undefined) continue;
    const file = await git.gitFileAt(directory, head, repository.prefix + history.resource);
    const last = history.entries.findLastIndex(
      ({ timestamp, after }) =>
        timestamp <= time &&
        (after === null || file === null || !after.stored || !file.content
          ? (after === null) === (file === null)
          : after.hash === file.fingerprint),
    );
    if (last < 0) continue;
    const entries = history.entries.slice(last + 1);
    const [first, ...rest] = entries;
    const kept = first?.merged ? [{ ...first, merged: undefined }, ...rest] : entries;
    if (kept.at(-1)?.id !== history.entries.at(-1)?.id) owner.mergeStarts.delete(history.resource);
    await saveHistory(projectId, owner, { ...history, entries: kept }, new Map());
  }
}

export function watchProjectHistory(listener: () => void): () => void {
  onHistoryChange = listener;
  return () => {
    onHistoryChange = undefined;
  };
}

export function hasPendingProjectFiles(): boolean {
  return [...owners.values()].some((owner) => Boolean(owner.queue));
}

export async function flushProjectFiles(): Promise<void> {
  await Promise.all([...owners.values()].flatMap(({ queue }) => (queue ? [queue] : [])));
}

function storedFile(
  projectId: string,
  resource: string,
  version: Version | null,
): Promise<StoredFile | null> {
  if (!version) return Promise.resolve(null);
  const content = version.stored
    ? readFile(join(resourceDirectory(projectId, resource), version.snapshot))
    : Promise.resolve(null);
  return content.then((bytes) => ({
    bytes: version.bytes,
    mode: version.mode,
    fingerprint: version.hash,
    content: bytes,
  }));
}

async function headFile(projectId: string, owner: Owner, resource: string) {
  const repository = await repositoryOf(projectId, owner);
  if (!repository) return null;
  return git.gitFileAt(projectDirectory(projectId), 'HEAD', repository.prefix + resource);
}

async function currentFile(projectId: string, resource: string): Promise<StoredFile | null> {
  const state = await readState(join(projectDirectory(projectId), resource));
  return (
    state && {
      bytes: state.bytes,
      mode: state.mode,
      fingerprint: state.hash,
      content: state.content,
    }
  );
}

function entryAt(history: History | undefined, eventId: string) {
  const index = history?.entries.findIndex(({ id }) => id === eventId) ?? -1;
  if (index < 0) throw new Error(i18nT('core.this_timeline_record_cannot'));
  return { index, entry: history!.entries[index]! };
}

interface ProjectTimelineEntry {
  fromEventId: string;
  toEventId: string;
  at: string;
  name?: string;
  exists: boolean;
  restorable: boolean;
  status: 'added' | 'modified' | 'deleted';
  source: ProjectChangeSource;
}

export function projectTimeline(projectId: string, file: string | null, limit: number) {
  const directory = projectDirectory(projectId);
  const resource = file === null ? null : resourceOf(directory, file);
  return serialized(projectId, async (owner) => {
    await prune(projectId, owner);
    const repository = await repositoryOf(projectId, owner);
    const log = repository ? await git.gitLog(directory, repository, resource, limit) : null;
    const history = resource === null ? undefined : owner.histories!.get(resource);
    const rows: { existed: boolean; entry: ProjectTimelineEntry }[] = [];
    let existed = Boolean(
      history?.entries.length &&
      repository &&
      (await git.gitHeadBlobId(directory, repository.prefix + resource!)),
    );
    for (const entry of history?.entries ?? []) {
      const last = rows.at(-1);
      const before = entry.merged && last ? last.existed : existed;
      const span = {
        toEventId: entry.id,
        exists: entry.after !== null,
        restorable: entry.after?.stored ?? true,
        status: !before ? 'added' : entry.after ? 'modified' : 'deleted',
      } as const;
      if (entry.merged && last) last.entry = { ...last.entry, ...span };
      else
        rows.push({
          existed,
          entry: {
            fromEventId: entry.id,
            at: new Date(entry.timestamp).toISOString(),
            ...(entry.name !== undefined && { name: entry.name }),
            source: entry.source,
            ...span,
          },
        });
      existed = entry.after !== null;
    }
    return {
      projectId,
      path: resource,
      git: log && { ...log, prefix: repository!.prefix },
      local: rows.map(({ entry }) => entry).toReversed(),
    };
  });
}

export function readProjectFileVersion(
  projectId: string,
  file: string,
  fromEventId: string,
  toEventId: string,
): Promise<FileChangeDetail> {
  const resource = resourceOf(projectDirectory(projectId), file);
  return serialized(projectId, async (owner) => {
    const history = owner.histories!.get(resource);
    const { index } = entryAt(history, fromEventId);
    const { entry } = entryAt(history, toEventId);
    const before =
      index > 0
        ? await storedFile(projectId, resource, history!.entries[index - 1]!.after)
        : await headFile(projectId, owner, resource);
    return storedFileChange({
      path: resource,
      before,
      after: await storedFile(projectId, resource, entry.after),
    });
  });
}

export function readProjectFileSnapshot(projectId: string, file: string, eventId: string) {
  const resource = resourceOf(projectDirectory(projectId), file);
  return serialized(projectId, async (owner) => {
    const { entry } = entryAt(owner.histories!.get(resource), eventId);
    const stored = await storedFile(projectId, resource, entry.after);
    return {
      bytes: stored?.content ? new Uint8Array(stored.content) : null,
      exists: entry.after !== null,
    };
  });
}

export function compareProjectFileVersions(
  projectId: string,
  file: string,
  from: ProjectVersionRef,
  to: ProjectVersionRef | null,
): Promise<FileChangeDetail> {
  const resource = resourceOf(projectDirectory(projectId), file);
  return serialized(projectId, async (owner) => {
    const read = async (ref: ProjectVersionRef | null) => {
      if (ref === null) return currentFile(projectId, resource);
      if (ref.kind === 'local')
        return storedFile(
          projectId,
          resource,
          entryAt(owner.histories!.get(resource), ref.eventId).entry.after,
        );
      const repository = await repositoryOf(projectId, owner);
      if (!repository) throw new Error(i18nT('core.this_project_is_not'));
      return git.gitFileAt(projectDirectory(projectId), ref.hash, repository.prefix + resource);
    };
    const before = await read(from);
    const after = await read(to);
    const detail = storedFileChange({ path: resource, before, after });
    const same =
      before && after && before.content && after.content
        ? before.content.equals(after.content) && before.mode === after.mode
        : before?.fingerprint === after?.fingerprint;
    return same ? { ...detail, patch: null, note: i18nT('core.the_file_content_is') } : detail;
  });
}

async function restoreContent(
  directory: string,
  target: string,
  content: Buffer | null,
  mode: number,
) {
  if (!content) {
    if ((await lstat(target).catch(notFound))?.isFile()) await rm(target);
    return;
  }
  const folder = dirname(target);
  await mkdir(folder, { recursive: true });
  const parent = await realpath(folder);
  const root = await realpath(directory);
  if (parent !== root && !inside(root, parent))
    throw new Error(i18nT('core.the_file_directory_has'));
  const temporary = join(parent, `.nisyro-restore-${randomBytes(16).toString('hex')}`);
  try {
    await writeFile(temporary, content, { flag: 'wx', flush: true });
    await chmod(temporary, mode);
    await rename(temporary, join(parent, basename(target)));
  } finally {
    await rm(temporary, { force: true });
  }
}

export function restoreProjectFileVersion(projectId: string, file: string, eventId: string) {
  const directory = projectDirectory(projectId);
  const resource = resourceOf(directory, file);
  return serialized(projectId, async (owner) => {
    const { entry } = entryAt(owner.histories!.get(resource), eventId);
    if (entry.after && !entry.after.stored) throw new Error(i18nT('core.file_contents_not_saved'));
    if (locked(owner, resource)) throw new Error(i18nT('core.the_file_is_in_2'));
    const target = join(directory, resource);
    const before = await readState(target);
    const stored = await storedFile(projectId, resource, entry.after);
    const unlock = lock(projectId, resource);
    try {
      await restoreContent(directory, target, stored?.content ?? null, entry.after?.mode ?? 0o644);
    } finally {
      unlock();
    }
    await record(
      projectId,
      owner,
      resource,
      { kind: 'state', state: before },
      await readState(target),
      {
        kind: 'restore',
      },
    );
  });
}

const ofTurn = (source: ProjectChangeSource, turnId: string) =>
  source.kind === 'agent' && (source.turnId === turnId || source.parentTurnId === turnId);

const turnReverted = (owner: Owner, turnId: string) =>
  [...owner.histories!.values()].some(({ entries }) =>
    entries.some(({ source }) => source.kind === 'revert' && source.turnIds.includes(turnId)),
  );

export function projectTurnRevertState(projectId: string, turnId: string) {
  return serialized(projectId, async (owner) => {
    await prune(projectId, owner);
    if (turnReverted(owner, turnId)) return 'reverted' as const;
    return [...owner.histories!.values()].some(({ entries }) =>
      entries.some(({ source }) => ofTurn(source, turnId)),
    )
      ? ('available' as const)
      : ('unsupported' as const);
  });
}

export function revertProjectTurn(projectId: string, turnId: string) {
  const directory = projectDirectory(projectId);
  return serialized(projectId, async (owner) => {
    await prune(projectId, owner);
    if (turnReverted(owner, turnId)) throw new Error(i18nT('core.this_round_of_changes'));
    const changes: { resource: string; before: StoredFile | null; current: State | null }[] = [];
    let edited = 0;
    for (const { resource, entries } of owner.histories!.values()) {
      const first = entries.findIndex(({ source }) => ofTurn(source, turnId));
      if (first < 0) continue;
      const after = entries.findLast(({ source }) => ofTurn(source, turnId))!.after;
      const before =
        first > 0
          ? await storedFile(projectId, resource, entries[first - 1]!.after)
          : await headFile(projectId, owner, resource);
      if ((before?.fingerprint ?? null) === (after?.hash ?? null)) continue;
      const current = await readState(join(directory, resource));
      if (!sameState(current, after)) edited++;
      changes.push({ resource, before, current });
    }
    if (!changes.length) throw new Error(i18nT('core.there_are_no_undoable'));
    if (changes.some(({ resource }) => locked(owner, resource)))
      throw new Error(i18nT('core.the_file_is_in'));
    if (edited) throw new Error(i18nT('core.files_have_been_changed', { value0: edited }));
    if (changes.some(({ before }) => before && !before.content))
      throw new Error(i18nT('core.some_files_have_not'));
    for (const { resource, before, current } of changes) {
      const target = join(directory, resource);
      const unlock = lock(projectId, resource);
      try {
        await restoreContent(directory, target, before?.content ?? null, before?.mode ?? 0o644);
      } finally {
        unlock();
      }
      await record(
        projectId,
        owner,
        resource,
        { kind: 'state', state: current },
        await readState(target),
        { kind: 'revert', turnIds: [turnId] },
      );
    }
  });
}

export function editProjectFileTimeline(
  projectId: string,
  file: string,
  eventId: string,
  name: string | null,
) {
  const resource = resourceOf(projectDirectory(projectId), file);
  return serialized(projectId, async (owner) => {
    const history = owner.histories!.get(resource);
    const { index, entry } = entryAt(history, eventId);
    if (name === null && index === 0) throw new Error(i18nT('core.the_earliest_record_cannot'));
    const { name: _name, merged: _merged, ...rest } = entry;
    const edited: Entry = name === null ? { ...rest, merged: true } : { ...rest, name };
    const entries = history!.entries.map((current) => (current.id === eventId ? edited : current));
    owner.mergeStarts.delete(resource);
    await saveHistory(projectId, owner, { ...history!, entries }, new Map());
  });
}

export function deleteProjectHistory(projectId: string): Promise<void> {
  return serialized(projectId, async (owner) => {
    owner.histories = new Map();
    await rm(storeDirectory(projectId), { recursive: true, force: true });
  }).finally(() => owners.delete(projectId));
}

export async function readProjectCommit(projectId: string, hash: string, base?: string) {
  return git.gitCommit(projectDirectory(projectId), hash, base);
}

export async function readProjectCommitFile(
  projectId: string,
  hash: string,
  path: string,
  oldPath?: string,
  base?: string,
): Promise<FileChangeDetail> {
  const directory = projectDirectory(projectId);
  return storedFileChange({
    path,
    before: await git.gitFileAt(directory, base ?? `${hash}^`, oldPath ?? path),
    after: await git.gitFileAt(directory, hash, path),
  });
}

export function projectCommitUrl(projectId: string, hash: string) {
  return git.githubCommitUrl(projectDirectory(projectId), hash);
}
