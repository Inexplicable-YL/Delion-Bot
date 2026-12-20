import { t as i18nT } from '../../protocol/i18n';
import { readOnlyTools, pathTools } from './capture-tools';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, watch } from 'node:fs';
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import type { Stats } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import type { FileChangeDetail, TurnChanges } from '../../protocol/agent';
import { hostPorts } from '../../ports';
import {
  readTurnChanges,
  saveTurnChanges,
  storedFileChange,
  type StoredChange,
  type StoredFile,
} from './changes';

const STORED_BYTE_LIMIT = 5 * 1024 * 1024;
const FILE_LIMIT = 10_000;
const WATCH_DELAY_MS = 100;
const MERGE_IDLE_MS = 15_000;
const MERGE_MAX_MS = 30_000;
const hasControlCharacter = (text: string) =>
  Array.from(text).some((character) => character < ' ' || character === '\x7f');
const hasFileErrorCode = (error: unknown, ...codes: string[]) =>
  error instanceof Error &&
  'code' in error &&
  typeof error.code === 'string' &&
  codes.includes(error.code);
const skipped = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__']);
const privateRuntime = new Set(['.home', '.cache']);
const roots = { privacy: 'chat-sessions', share: 'chat-share' } as const;
type Root = keyof typeof roots;
const uuid = /^[0-9a-f-]{36}$/i;

interface FileVersion {
  resource: string;
  snapshot: string;
  hash: string;
  bytes: number;
  mode: number;
  stored: boolean;
}

export interface AgentActor {
  kind: 'agent';
  sessionId: string;
  turnId: string;
  parentTurnId?: string;
}

type UserFileOperation = 'workspace' | 'rename' | 'move' | 'undo-redo';

export type ChangeSource =
  | { kind: 'user'; operation?: UserFileOperation }
  | AgentActor
  | { kind: 'branch'; sessionId: string; entryId: string }
  | { kind: 'restore' }
  | { kind: 'revert'; turnIds: string[] };

interface FileChange {
  path: string;
  before: FileVersion | null;
  after: FileVersion | null;
}

interface ChangeEvent {
  id: string;
  at: string;
  source: ChangeSource;
  startsTurns: string[];
  changes: FileChange[];
}

type PendingEvent = Omit<ChangeEvent, 'id'>;
type StoredEvent = Omit<ChangeEvent, 'changes'> & { resources: string[] };
type ResourceEntry = { id: string; timestamp: number; after: Omit<FileVersion, 'resource'> | null };
type ResourceHistory = { version: 1; resource: string; entries: ResourceEntry[] };
type OpenEvent = PendingEvent & { startedAt: number; deadline: number; timer: NodeJS.Timeout };
type FileTree = Map<string, FileVersion>;

interface Owner {
  loaded: boolean;
  events: ChangeEvent[];
  pending: PendingEvent[];
  openEvent?: OpenEvent;
  inflight: PendingEvent[];
  flushing?: Promise<void>;
  tree: FileTree;
  snapshots: Map<string, Buffer>;
  seen: Map<string, { bytes: number; mtimeMs: number; ctimeMs: number; version: FileVersion }>;
  turnStarts: string[];
  dirty: boolean;
  windows: AgentActor[];
  locks: Map<string, number>;
  exclusive: Promise<void>;
  queue?: Promise<unknown>;
  timer?: ReturnType<typeof setTimeout>;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const user: ChangeSource = { kind: 'user' };
const workspace: ChangeSource = { kind: 'user', operation: 'workspace' };

function storeDirectory(sessionId: string) {
  if (!uuid.test(sessionId)) throw new Error(i18nT('core.invalid_session_id'));
  return join(hostPorts().paths.userData(), 'chat-local-history', sessionId);
}
const eventsFile = (sessionId: string) => join(storeDirectory(sessionId), 'events.json');
const resourceDirectory = (sessionId: string, resource: string) =>
  join(storeDirectory(sessionId), createHash('sha256').update(resource).digest('hex'));
const snapshotFile = (sessionId: string, version: FileVersion) =>
  join(resourceDirectory(sessionId, version.resource), version.snapshot);
const rootDirectory = (sessionId: string, root: Root) =>
  join(hostPorts().paths.storage(), roots[root], sessionId);

function hostPath(sessionId: string, path: string) {
  const [root, ...parts] = path.split('/');
  return join(rootDirectory(sessionId, root as Root), ...parts);
}

const fingerprint = (content: Buffer) => createHash('sha256').update(content).digest('hex');
const largeFileFingerprint = (info: Stats) => `large:${info.size}:${info.mtimeMs}`;

async function readSnapshots(
  sessionId: string,
  owner: Owner,
  versions: (FileVersion | null)[],
): Promise<Map<string, Buffer>> {
  const snapshots = new Map<string, Buffer>();
  for (const version of versions) {
    if (!version?.stored || snapshots.has(version.snapshot)) continue;
    snapshots.set(
      version.snapshot,
      owner.snapshots.get(version.snapshot) ?? (await readFile(snapshotFile(sessionId, version))),
    );
  }
  return snapshots;
}

const owners = new Map<string, Owner>();
let watching = false;
let onShareHistoryChange: (() => void) | undefined;
function ownerOf(sessionId: string): Owner {
  let owner = owners.get(sessionId);
  if (!owner) {
    owner = {
      loaded: false,
      events: [],
      pending: [],
      inflight: [],
      tree: new Map(),
      snapshots: new Map(),
      seen: new Map(),
      turnStarts: [],
      dirty: false,
      windows: [],
      locks: new Map(),
      exclusive: Promise.resolve(),
    };
    owners.set(sessionId, owner);
  }
  return owner;
}

function serialized<T>(sessionId: string, work: (owner: Owner) => Promise<T>): Promise<T> {
  const owner = ownerOf(sessionId);
  const run = async () => {
    if (!owner.loaded) await load(sessionId, owner);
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

async function readEventIndex(sessionId: string): Promise<StoredEvent[]> {
  try {
    return JSON.parse(await readFile(eventsFile(sessionId), 'utf8')) as StoredEvent[];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

async function readEvents(sessionId: string): Promise<ChangeEvent[]> {
  const index = await readEventIndex(sessionId);
  const histories = new Map<string, Map<string, ResourceEntry>>();
  for (const resource of new Set(index.flatMap((event) => event.resources))) {
    const file = join(resourceDirectory(sessionId, resource), 'entries.json');
    const history = JSON.parse(await readFile(file, 'utf8')) as ResourceHistory;
    histories.set(resource, new Map(history.entries.map((entry) => [entry.id, entry])));
  }
  const tree: FileTree = new Map();
  return index.map(({ resources, ...event }) => ({
    ...event,
    changes: resources.map((path) => {
      const entry = histories.get(path)!.get(event.id);
      if (!entry) throw new Error(i18nT('core.missing_file_history', { value0: path }));
      const before = tree.get(path) ?? null;
      const after = entry.after ? { ...entry.after, resource: path } : null;
      if (after) tree.set(path, after);
      else tree.delete(path);
      return { path, before, after };
    }),
  }));
}

async function writeHistoryFile(file: string, content: string | Buffer) {
  await writeFile(file + '.tmp', content, { flush: true });
  await rename(file + '.tmp', file);
}

async function writeEvents(sessionId: string, previous: ChangeEvent[], added: ChangeEvent[]) {
  const histories = new Map<string, ResourceEntry[]>();
  for (const event of added) for (const { path } of event.changes) histories.set(path, []);
  const events = [...previous, ...added];
  const index = events.map(({ changes, ...event }): StoredEvent => {
    for (const { path, after } of changes) {
      const entries = histories.get(path);
      if (!entries) continue;
      const version = after && {
        snapshot: after.snapshot,
        hash: after.hash,
        bytes: after.bytes,
        mode: after.mode,
        stored: after.stored,
      };
      entries.push({ id: event.id, timestamp: Date.parse(event.at), after: version });
    }
    return { ...event, resources: changes.map(({ path }) => path) };
  });
  await mkdir(storeDirectory(sessionId), { recursive: true });
  for (const [resource, entries] of histories) {
    const directory = resourceDirectory(sessionId, resource);
    await mkdir(directory, { recursive: true });
    const history: ResourceHistory = { version: 1, resource, entries };
    await writeHistoryFile(join(directory, 'entries.json'), JSON.stringify(history));
  }
  await writeHistoryFile(eventsFile(sessionId), JSON.stringify(index));
}

function replayTree(owner: Owner) {
  owner.tree.clear();
  for (const event of owner.events)
    for (const change of event.changes)
      if (change.after) owner.tree.set(change.path, change.after);
      else owner.tree.delete(change.path);
}

async function load(sessionId: string, owner: Owner) {
  owner.events = await readEvents(sessionId);
  replayTree(owner);
  await sync(sessionId, owner, workspace);
  owner.loaded = true;
}

const snapshotVersions = (events: PendingEvent[]) =>
  new Map(
    events.flatMap(({ changes }) =>
      changes.flatMap(({ after }) => (after?.stored ? [[after.snapshot, after] as const] : [])),
    ),
  );

function prunePendingSnapshots(owner: Owner) {
  const live = snapshotVersions(
    owner.openEvent
      ? [...owner.inflight, ...owner.pending, owner.openEvent]
      : [...owner.inflight, ...owner.pending],
  );
  for (const id of owner.snapshots.keys()) if (!live.has(id)) owner.snapshots.delete(id);
}

async function writeBatch(sessionId: string, owner: Owner) {
  const events = owner.inflight.map(({ at, source, startsTurns, changes }) => ({
    id: randomBytes(20).toString('hex'),
    at,
    source,
    startsTurns,
    changes,
  }));
  for (const [id, version] of snapshotVersions(events)) {
    const content = owner.snapshots.get(id);
    if (!content) continue;
    const file = snapshotFile(sessionId, version);
    await mkdir(dirname(file), { recursive: true });
    await writeHistoryFile(file, content);
  }
  await writeEvents(sessionId, owner.events, events);
  owner.events.push(...events);
  if (events.some((event) => event.changes.some(({ path }) => path.startsWith('share/'))))
    onShareHistoryChange?.();
}

function flush(sessionId: string, owner: Owner): Promise<void> {
  if (!owner.pending.length) return owner.flushing ?? Promise.resolve();
  owner.flushing ??= (async () => {
    try {
      while (owner.pending.length) {
        owner.inflight = owner.pending.splice(0);
        try {
          await writeBatch(sessionId, owner);
        } catch (error) {
          owner.pending.unshift(...owner.inflight);
          throw error;
        } finally {
          owner.inflight = [];
          prunePendingSnapshots(owner);
        }
      }
    } finally {
      owner.flushing = undefined;
    }
  })();
  return owner.flushing;
}

async function flushed(sessionId: string, owner: Owner) {
  await owner.flushing?.catch(() => {});
  closeMergeWindow(owner);
  await flush(sessionId, owner);
}

const locked = (owner: Owner, path: string) =>
  [...owner.locks.keys()].some((key) => path === key || path.startsWith(`${key}/`));

const tracked = (path: string) => {
  const parts = path.split('/');
  return (
    !parts.some((part) => skipped.has(part) || hasControlCharacter(part)) &&
    !(parts[0] === 'privacy' && privateRuntime.has(parts[1] ?? ''))
  );
};

const within = (path: string, scope: string | undefined) =>
  !scope || path === scope || path.startsWith(`${scope}/`);

async function scan(sessionId: string, owner: Owner, scope?: string): Promise<FileTree> {
  const tree: FileTree = new Map();
  for (const [path, version] of owner.tree)
    if (within(path, scope) && locked(owner, path)) tree.set(path, version);
  const visit = async (path: string, file: string, info: Stats) => {
    if (tree.size >= FILE_LIMIT) throw new Error(i18nT('core.over_10_000_chat'));
    const mode = info.mode & 0o111 ? 0o755 : 0o644;
    const previous = owner.tree.get(path);
    const seen = owner.seen.get(path);
    if (
      seen &&
      previous?.snapshot === seen.version.snapshot &&
      seen.bytes === info.size &&
      seen.mtimeMs === info.mtimeMs &&
      seen.ctimeMs === info.ctimeMs
    ) {
      tree.set(path, { ...previous, mode });
      return;
    }
    const content = info.size <= STORED_BYTE_LIMIT ? await readFile(file) : null;
    const hash = content ? fingerprint(content) : largeFileFingerprint(info);
    const version: FileVersion = {
      resource: path,
      snapshot: previous?.hash === hash ? previous.snapshot : randomBytes(16).toString('hex'),
      hash,
      bytes: content?.length ?? info.size,
      mode,
      stored: content !== null,
    };
    owner.seen.set(path, {
      bytes: info.size,
      mtimeMs: info.mtimeMs,
      ctimeMs: info.ctimeMs,
      version,
    });
    if (content && previous?.hash !== hash) owner.snapshots.set(version.snapshot, content);
    tree.set(path, version);
  };
  const paths = scope ? [scope] : (Object.keys(roots) as string[]);
  while (paths.length) {
    const path = paths.pop()!;
    if (!tracked(path) || locked(owner, path)) continue;
    const file = hostPath(sessionId, path);
    const info = await lstat(file).catch((error: unknown) => {
      if (hasFileErrorCode(error, 'ENOENT')) return null;
      throw error;
    });
    if (info?.isDirectory())
      for (const name of await readdir(file).catch((error: unknown) => {
        if (hasFileErrorCode(error, 'ENOENT')) return [];
        throw error;
      }))
        paths.push(`${path}/${name}`);
    else if (info?.isFile() && path.includes('/')) await visit(path, file, info);
  }
  return tree;
}

function changesBetween(before: FileTree, after: FileTree): FileChange[] {
  return [...new Set([...before.keys(), ...after.keys()])].sort().flatMap((path) => {
    const old = before.get(path) ?? null;
    const current = after.get(path) ?? null;
    return old?.hash === current?.hash && old?.mode === current?.mode
      ? []
      : [{ path, before: old, after: current }];
  });
}

const sameVersion = (left: FileVersion | null, right: FileVersion | null) =>
  left?.hash === right?.hash && left?.mode === right?.mode;

function closeMergeWindow(owner: Owner) {
  const event = owner.openEvent;
  if (!event) return;
  clearTimeout(event.timer);
  owner.openEvent = undefined;
  if (event.changes.length || event.startsTurns.length) owner.pending.push(event);
}

function flushInBackground(sessionId: string, owner: Owner) {
  void flush(sessionId, owner).catch((error: unknown) =>
    console.error(i18nT('core.failed_to_save_chat'), error),
  );
}

function append(sessionId: string, owner: Owner, source: ChangeSource, changes: FileChange[]) {
  if (!changes.length) return;
  for (const change of changes)
    if (change.after) owner.tree.set(change.path, change.after);
    else owner.tree.delete(change.path);
  const startsTurns = owner.turnStarts.splice(0);
  const now = Date.now();
  const at = new Date(now).toISOString();
  const last = owner.openEvent;
  const merge =
    last &&
    now < last.deadline &&
    !startsTurns.length &&
    JSON.stringify(last.source) === JSON.stringify(source);
  if (merge) {
    for (const change of changes) {
      const index = last.changes.findIndex(({ path }) => path === change.path);
      if (index < 0) last.changes.push(change);
      else if (sameVersion(last.changes[index]!.before, change.after)) {
        const before = last.changes[index]!.before;
        if (before) owner.tree.set(change.path, before);
        last.changes.splice(index, 1);
      } else last.changes[index] = { ...last.changes[index]!, after: change.after };
    }
    clearTimeout(last.timer);
  } else closeMergeWindow(owner);

  if (source.kind === 'user' || source.kind === 'agent') {
    const startedAt = merge ? last.startedAt : now;
    const deadline = Math.min(now + MERGE_IDLE_MS, startedAt + MERGE_MAX_MS);
    const timer = setTimeout(() => {
      closeMergeWindow(owner);
      flushInBackground(sessionId, owner);
    }, deadline - now);
    timer.unref();
    owner.openEvent = {
      at,
      source,
      startsTurns: merge ? last.startsTurns : startsTurns,
      changes: merge ? last.changes : changes,
      startedAt,
      deadline,
      timer,
    };
  } else owner.pending.push({ at, source, startsTurns, changes });
  prunePendingSnapshots(owner);
  if (owner.pending.length) flushInBackground(sessionId, owner);
}

async function sync(sessionId: string, owner: Owner, source: ChangeSource, scope?: string) {
  if (!scope) owner.dirty = false;
  const before = scope
    ? new Map([...owner.tree].filter(([path]) => within(path, scope)))
    : owner.tree;
  append(sessionId, owner, source, changesBetween(before, await scan(sessionId, owner, scope)));
}

const current = (owner: Owner) => owner.windows.at(-1) ?? workspace;
const syncCurrent = (sessionId: string, owner: Owner) => sync(sessionId, owner, current(owner));

export function startChatTurn(sessionId: string, turnId: string): Promise<void> {
  return serialized(sessionId, async (owner) => {
    await syncCurrent(sessionId, owner);
    owner.turnStarts.push(turnId);
  });
}

export async function openChatWindow(
  sessionId: string,
  actor: AgentActor,
  exclusive: boolean,
): Promise<() => Promise<void>> {
  const owner = ownerOf(sessionId);
  let release = () => {};
  if (exclusive) {
    const previous = owner.exclusive;
    owner.exclusive = new Promise((resolve) => {
      release = resolve;
    });
    await previous;
  }
  try {
    await serialized(sessionId, async () => {
      if (!watching || owner.dirty) await syncCurrent(sessionId, owner);
      owner.windows.push(actor);
    });
  } catch (error) {
    release();
    throw error;
  }
  let closing: Promise<void> | undefined;
  return () =>
    (closing ??= serialized(sessionId, async () => {
      try {
        await sync(sessionId, owner, actor);
      } finally {
        owner.windows.splice(owner.windows.indexOf(actor), 1);
      }
    }).finally(release));
}

function lockPath(sessionId: string, path: string, source: ChangeSource): () => Promise<void> {
  const owner = ownerOf(sessionId);
  owner.locks.set(path, (owner.locks.get(path) ?? 0) + 1);
  let releasing: Promise<void> | undefined;
  return () =>
    (releasing ??= serialized(sessionId, async () => {
      const count = owner.locks.get(path)! - 1;
      if (count) owner.locks.set(path, count);
      else owner.locks.delete(path);
      await sync(sessionId, owner, source, path);
    }));
}

function toolPath(sessionId: string, raw: string): string | null {
  const absolute = isAbsolute(raw) ? raw : join(rootDirectory(sessionId, 'privacy'), raw);
  const key = chatFileKey(absolute);
  return key?.sessionId === sessionId ? key.path : null;
}

const toolEnds = new Map<string, Map<string, () => Promise<void>>>();

export async function beginChatTool(
  ownerId: string,
  actor: AgentActor,
  call: { toolName: string; toolCallId: string; input: Record<string, unknown> },
): Promise<void> {
  if (readOnlyTools.has(call.toolName)) return;
  let end: () => Promise<void>;
  if (pathTools.has(call.toolName)) {
    const path = typeof call.input.path === 'string' ? toolPath(ownerId, call.input.path) : null;
    if (!path) return;
    end = lockPath(ownerId, path, actor);
  } else end = await openChatWindow(ownerId, actor, true);
  const ends = toolEnds.get(actor.sessionId) ?? new Map<string, () => Promise<void>>();
  ends.set(call.toolCallId, end);
  toolEnds.set(actor.sessionId, ends);
}

export async function endChatTool(sessionId: string, toolCallId: string): Promise<void> {
  const end = toolEnds.get(sessionId)?.get(toolCallId);
  toolEnds.get(sessionId)?.delete(toolCallId);
  await end?.();
}

export async function endChatTools(sessionId: string): Promise<void> {
  const ends = [...(toolEnds.get(sessionId)?.values() ?? [])];
  toolEnds.delete(sessionId);
  await Promise.all(ends.map((end) => end()));
}

export function userChatWrite<T>(paths: string[], work: () => T, operation?: UserFileOperation): T {
  const source: ChangeSource = operation ? { kind: 'user', operation } : user;
  const releases = paths.flatMap((path) => {
    const key = chatFileKey(path);
    return key ? [lockPath(key.sessionId, key.path, source)] : [];
  });
  const release = () => {
    for (const end of releases)
      void end().catch((error: unknown) =>
        console.error(i18nT('core.failed_to_record_chat'), error),
      );
  };
  let result: T;
  try {
    result = work();
  } catch (error) {
    release();
    throw error;
  }
  if (result instanceof Promise) return result.finally(release) as T;
  release();
  return result;
}

export function watchChatFiles(
  sessionExists: (id: string) => boolean,
  onHistoryChange: () => void,
): () => void {
  const storage = hostPorts().paths.storage();
  const watchers = (Object.entries(roots) as [Root, string][]).map(([root, directory]) => {
    const base = join(storage, directory);
    mkdirSync(base, { recursive: true });
    const watcher = watch(base, { recursive: true, persistent: false }, (_event, name) => {
      if (!name) return;
      const [sessionId, first] = name.split(/[\\/]/);
      if (!sessionId || !uuid.test(sessionId) || !sessionExists(sessionId)) return;
      if (root === 'privacy' && first && privateRuntime.has(first)) return;
      const owner = ownerOf(sessionId);
      owner.dirty = true;
      clearTimeout(owner.timer);
      owner.timer = setTimeout(() => {
        owner.timer = undefined;
        if (!sessionExists(sessionId)) return;
        void serialized(sessionId, (current) => syncCurrent(sessionId, current)).catch(
          (error: unknown) => console.error(i18nT('core.failed_to_record_chat'), error),
        );
      }, WATCH_DELAY_MS);
    });
    watcher.on('error', (error) => {
      watching = false;
      console.error(i18nT('core.chat_file_monitoring_failed'), error);
    });
    return watcher;
  });
  onShareHistoryChange = onHistoryChange;
  watching = true;
  return () => {
    for (const watcher of watchers) watcher.close();
    onShareHistoryChange = undefined;
    watching = false;
  };
}

export function hasPendingChatFiles(): boolean {
  return [...owners.values()].some((owner) =>
    Boolean(
      owner.dirty || owner.queue || owner.openEvent || owner.pending.length || owner.flushing,
    ),
  );
}

export async function flushChatFiles(): Promise<void> {
  await Promise.all(
    [...owners.keys()].map((sessionId) =>
      serialized(sessionId, async (owner) => {
        clearTimeout(owner.timer);
        owner.timer = undefined;
        if (owner.dirty) await syncCurrent(sessionId, owner);
        await flushed(sessionId, owner);
      }).catch((error: unknown) => console.error(i18nT('core.failed_to_save_chat'), error)),
    ),
  );
}

function storedFile(
  version: FileVersion | null,
  snapshots: Map<string, Buffer>,
): StoredFile | null {
  if (!version) return null;
  return {
    bytes: version.bytes,
    mode: version.mode,
    fingerprint: version.hash,
    content: version.stored ? snapshots.get(version.snapshot)! : null,
  };
}

const changedVersions = (changes: FileChange[]) =>
  changes.flatMap(({ before, after }) => [before, after]);

const ofTurns = (source: ChangeSource, turnIds: ReadonlySet<string>) =>
  source.kind === 'agent' &&
  (turnIds.has(source.turnId) ||
    (source.parentTurnId !== undefined && turnIds.has(source.parentTurnId)));

function sharedTurnChanges(events: Pick<ChangeEvent, 'source' | 'changes'>[], turnId: string) {
  const net = new Map<string, FileChange>();
  const turnIds = new Set([turnId]);
  for (const event of events)
    if (ofTurns(event.source, turnIds))
      for (const change of event.changes)
        if (change.path.startsWith('share/')) {
          const previous = net.get(change.path);
          net.set(change.path, {
            ...change,
            before: previous ? previous.before : change.before,
          });
        }
  return [...net.values()].filter(({ before, after }) => before?.hash !== after?.hash);
}

export async function freezeChatTurn(
  ownerId: string,
  sessionId: string,
  turnId: string,
  startedAt: string,
  runStatus: TurnChanges['runStatus'],
  unavailableReason?: string,
): Promise<void> {
  const previous = await readTurnChanges(sessionId, turnId);
  const warnings = unavailableReason ? [unavailableReason] : [];
  const files: StoredChange[] = [];
  if (!unavailableReason)
    try {
      await serialized(ownerId, async (owner) => {
        await flushed(ownerId, owner).catch((error: unknown) =>
          console.error(i18nT('core.failed_to_save_chat'), error),
        );
        const events = [...owner.events, ...owner.pending];
        if (owner.openEvent) events.push(owner.openEvent);
        const changed = sharedTurnChanges(events, turnId);
        const blobs = await readSnapshots(ownerId, owner, changedVersions(changed));
        for (const change of changed)
          files.push({
            path: hostPath(ownerId, change.path),
            before: storedFile(change.before, blobs),
            after: storedFile(change.after, blobs),
          });
      });
    } catch (error) {
      warnings.push(errorText(error));
    }
  await saveTurnChanges(
    sessionId,
    {
      turnId,
      cwd: rootDirectory(ownerId, 'share'),
      startedAt: previous?.startedAt ?? startedAt,
      finishedAt: new Date().toISOString(),
      runStatus,
      state: warnings.length ? 'unavailable' : 'complete',
      warnings,
    },
    files,
  );
}

const insideRoot = (root: string, path: string) => {
  const offset = relative(root, path);
  return offset !== '..' && !offset.startsWith(`..${sep}`) && !isAbsolute(offset);
};

async function restore(sessionId: string, path: string, content: Buffer | null, mode: number) {
  const target = hostPath(sessionId, path);
  const existing = await currentHistoryFile(sessionId, path);
  if (!content) {
    if (existing) await rm(target);
    return;
  }
  const directory = dirname(target);
  await mkdir(directory, { recursive: true });
  const root = await realpath(rootDirectory(sessionId, path.split('/')[0] as Root));
  const parent = await realpath(directory);
  if (!insideRoot(root, parent)) throw new Error(i18nT('core.the_file_directory_has'));
  const temporary = join(parent, `.nisyro-restore-${randomBytes(16).toString('hex')}`);
  try {
    await writeFile(temporary, content, { flag: 'wx', flush: true });
    await chmod(temporary, mode);
    await rename(temporary, join(parent, basename(target)));
  } finally {
    await rm(temporary, { force: true });
  }
}

export function revertChatTurns(sessionId: string, turnIds: string[]) {
  return serialized(sessionId, async (owner) => {
    await syncCurrent(sessionId, owner);
    await flushed(sessionId, owner);
    const reverted = new Set(turnIds);
    const state = new Map(owner.tree);
    const restored = new Map<string, FileVersion | null>();
    for (const event of owner.events.toReversed()) {
      if (!ofTurns(event.source, reverted)) continue;
      for (const change of event.changes) {
        if ((state.get(change.path)?.hash ?? null) !== (change.after?.hash ?? null)) continue;
        if (change.before && !change.before.stored) continue;
        restored.set(change.path, change.before);
        if (change.before) state.set(change.path, change.before);
        else state.delete(change.path);
      }
    }
    await restoreVersions(sessionId, owner, restored);
    await sync(sessionId, owner, { kind: 'revert', turnIds });
  });
}

async function restoreVersions(
  sessionId: string,
  owner: Owner,
  versions: ReadonlyMap<string, FileVersion | null>,
) {
  const blobs = await readSnapshots(sessionId, owner, [...versions.values()]);
  for (const [path, version] of versions)
    await restore(
      sessionId,
      path,
      version ? blobs.get(version.snapshot)! : null,
      version?.mode ?? 0o644,
    );
}

const turnReverted = (owner: Owner, turnId: string) =>
  owner.events.some(({ source }) => source.kind === 'revert' && source.turnIds.includes(turnId));

export function chatTurnReverted(sessionId: string, turnId: string) {
  return serialized(sessionId, async (owner) => {
    await flushed(sessionId, owner);
    return turnReverted(owner, turnId);
  });
}

export function revertChatTurn(sessionId: string, turnId: string) {
  return serialized(sessionId, async (owner) => {
    await syncCurrent(sessionId, owner);
    await flushed(sessionId, owner);
    if (turnReverted(owner, turnId)) throw new Error(i18nT('core.this_round_of_changes'));
    const changes = sharedTurnChanges(owner.events, turnId);
    if (!changes.length) throw new Error(i18nT('core.there_are_no_undoable'));
    if (owner.windows.length || changes.some(({ path }) => locked(owner, path)))
      throw new Error(i18nT('core.the_file_is_in'));
    const edited = changes.filter(
      ({ path, after }) => (owner.tree.get(path)?.hash ?? null) !== (after?.hash ?? null),
    );
    if (edited.length)
      throw new Error(i18nT('core.files_have_been_changed', { value0: edited.length }));
    if (changes.some(({ before }) => before && !before.stored))
      throw new Error(i18nT('core.some_files_exceed_5'));
    await restoreVersions(
      sessionId,
      owner,
      new Map(changes.map(({ path, before }) => [path, before])),
    );
    await sync(sessionId, owner, { kind: 'revert', turnIds: [turnId] });
    await flushed(sessionId, owner);
  });
}

export function branchChatFiles(
  sourceId: string,
  targetId: string,
  entryId: string,
  laterTurnIds: string[],
) {
  return serialized(sourceId, async (source) => {
    await syncCurrent(sourceId, source);
    await flushed(sourceId, source);
    const later = new Set(laterTurnIds);
    const next = source.events.findIndex((event) =>
      event.startsTurns.some((turnId) => later.has(turnId)),
    );
    const events = next < 0 ? source.events : source.events.slice(0, next);
    await serialized(targetId, async (target) => {
      if (events.length) {
        for (const version of snapshotVersions(events).values()) {
          const file = snapshotFile(targetId, version);
          await mkdir(dirname(file), { recursive: true });
          await copyFile(snapshotFile(sourceId, version), file);
        }
        await writeEvents(targetId, [], events);
        target.events = [...events];
        replayTree(target);
      }
      for (const [path, version] of target.tree) {
        const file = hostPath(targetId, path);
        await mkdir(dirname(file), { recursive: true });
        if (version.stored) await copyFile(snapshotFile(targetId, version), file);
        else if (source.tree.get(path)?.hash === version.hash)
          await copyFile(hostPath(sourceId, path), file);
        else continue;
        await chmod(file, version.mode);
      }
      await sync(targetId, target, { kind: 'branch', sessionId: sourceId, entryId });
    });
  });
}

export async function deleteChatFiles(sessionId: string): Promise<void> {
  const owner = ownerOf(sessionId);
  owner.loaded = true;
  await serialized(sessionId, async () => {
    closeMergeWindow(owner);
    owner.pending = [];
    await owner.flushing?.catch(() => {});
    await rm(storeDirectory(sessionId), { recursive: true, force: true });
  });
  clearTimeout(owner.timer);
  owners.delete(sessionId);
}

export function chatFileKey(file: string): { sessionId: string; path: string } | null {
  const storage = hostPorts().paths.storage();
  for (const [root, directory] of Object.entries(roots)) {
    const part = relative(join(storage, directory), file);
    if (!part || part === '..' || part.startsWith(`..${sep}`) || isAbsolute(part)) continue;
    const [sessionId, ...rest] = part.split(sep);
    return sessionId && uuid.test(sessionId) && rest.length
      ? { sessionId, path: [root, ...rest].join('/') }
      : null;
  }
  return null;
}

type TimelineEdit = { path: string; eventId: string; name?: string; deleted?: true };

const timelineEditsFile = (sessionId: string) => join(storeDirectory(sessionId), 'timeline.json');

async function readTimelineEdits(sessionId: string): Promise<TimelineEdit[]> {
  try {
    return JSON.parse(await readFile(timelineEditsFile(sessionId), 'utf8')) as TimelineEdit[];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

function timelineEntries(owner: Owner, path: string, edits: TimelineEdit[]) {
  const byEvent = new Map(
    edits.filter((edit) => edit.path === path).map((edit) => [edit.eventId, edit]),
  );
  const entries: { event: ChangeEvent; toEventId: string; change: FileChange; name?: string }[] =
    [];
  for (const event of owner.events) {
    const change = event.changes.find((change) => change.path === path);
    if (!change) continue;
    const edit = byEvent.get(event.id);
    if (edit?.deleted) {
      const previous = entries.at(-1)!;
      previous.change = { ...previous.change, after: change.after };
      previous.toEventId = event.id;
    } else entries.push({ event, toEventId: event.id, change, name: edit?.name });
  }
  return entries;
}

export function chatFileHistory(sessionId: string, path: string) {
  return serialized(sessionId, async (owner) => {
    await owner.flushing?.catch(() => {});
    return timelineEntries(owner, path, await readTimelineEdits(sessionId));
  });
}

export async function listChatFileHistory(sessionIds: ReadonlySet<string>) {
  const directories = await readdir(join(hostPorts().paths.userData(), 'chat-local-history')).catch(
    (error: unknown) => {
      if (hasFileErrorCode(error, 'ENOENT')) return [];
      throw error;
    },
  );
  const files: { sessionId: string; path: string; file: string; at: string; deleted: boolean }[] =
    [];
  for (const sessionId of directories) {
    if (!sessionIds.has(sessionId)) continue;
    const latest = new Map<string, string>();
    const events = owners.has(sessionId)
      ? await serialized(sessionId, async (owner) => {
          await owner.flushing?.catch(() => {});
          return owner.events.map(({ at, changes }) => ({
            at,
            resources: changes.map(({ path }) => path),
          }));
        })
      : await readEventIndex(sessionId);
    for (const event of events)
      for (const path of event.resources) if (path.startsWith('share/')) latest.set(path, event.at);
    for (const entry of await Promise.all(
      [...latest].map(async ([path, at]) => {
        const file = hostPath(sessionId, path);
        const info = await lstat(file).catch((error: unknown) => {
          if (hasFileErrorCode(error, 'ENOENT', 'ENOTDIR')) return null;
          throw error;
        });
        return { sessionId, path, file, at, deleted: !info?.isFile() };
      }),
    ))
      files.push(entry);
  }
  return files.sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || a.path.localeCompare(b.path));
}

export function editChatFileHistory(
  sessionId: string,
  path: string,
  eventId: string,
  name: string | null,
) {
  return serialized(sessionId, async (owner) => {
    await owner.flushing?.catch(() => {});
    const edits = await readTimelineEdits(sessionId);
    const index = timelineEntries(owner, path, edits).findIndex(
      ({ event }) => event.id === eventId,
    );
    if (index < 0) throw new Error(i18nT('core.this_timeline_record_cannot'));
    if (name === null && index === 0) throw new Error(i18nT('core.the_earliest_record_cannot'));
    const file = timelineEditsFile(sessionId);
    const next = edits.filter((edit) => edit.path !== path || edit.eventId !== eventId);
    next.push(name === null ? { path, eventId, deleted: true } : { path, eventId, name });
    await writeHistoryFile(file, JSON.stringify(next));
    onShareHistoryChange?.();
  });
}

function fileChangeAt(owner: Owner, eventId: string, path: string): FileChange {
  const change = owner.events
    .find((event) => event.id === eventId)
    ?.changes.find((change) => change.path === path);
  if (!change) throw new Error(i18nT('core.there_is_no_record'));
  return change;
}

export function readChatFileVersion(
  sessionId: string,
  fromEventId: string,
  toEventId: string,
  path: string,
): Promise<FileChangeDetail> {
  return serialized(sessionId, async (owner) => {
    await owner.flushing?.catch(() => {});
    const before = fileChangeAt(owner, fromEventId, path).before;
    const after = fileChangeAt(owner, toEventId, path).after;
    const blobs = await readSnapshots(sessionId, owner, [before, after]);
    return storedFileChange({
      path,
      before: storedFile(before, blobs),
      after: storedFile(after, blobs),
    });
  });
}

async function currentHistoryFile(sessionId: string, path: string): Promise<Stats | null> {
  const parts = path.split('/');
  for (let end = 1; end <= parts.length; end++) {
    const info = await lstat(hostPath(sessionId, parts.slice(0, end).join('/'))).catch(
      (error: unknown) => {
        if (hasFileErrorCode(error, 'ENOENT')) return null;
        throw error;
      },
    );
    if (!info) return null;
    if (end === parts.length ? !info.isFile() : !info.isDirectory())
      throw new Error(i18nT('core.the_history_file_or'));
    if (end === parts.length) return info;
  }
  return null;
}

export function readChatFileSnapshot(sessionId: string, path: string, eventId: string) {
  return serialized(sessionId, async (owner) => {
    await owner.flushing?.catch(() => {});
    const version = fileChangeAt(owner, eventId, path).after;
    const bytes = version?.stored
      ? new Uint8Array((await readSnapshots(sessionId, owner, [version])).get(version.snapshot)!)
      : null;
    return { bytes, exists: version !== null };
  });
}

export function compareChatFileVersions(
  sessionId: string,
  path: string,
  fromId: string,
  toId: string | null,
) {
  return serialized(sessionId, async (owner) => {
    await owner.flushing?.catch(() => {});
    const from = fileChangeAt(owner, fromId, path).after;
    const to = toId ? fileChangeAt(owner, toId, path).after : null;
    const blobs = await readSnapshots(sessionId, owner, [from, to]);
    const before = storedFile(from, blobs);
    let after = storedFile(to, blobs);
    if (toId === null) {
      if (!path.startsWith('share/')) throw new Error(i18nT('core.please_select_a_file'));
      const info = await currentHistoryFile(sessionId, path);
      if (info) {
        const content =
          info.size <= STORED_BYTE_LIMIT ? await readFile(hostPath(sessionId, path)) : null;
        after = {
          bytes: info.size,
          mode: info.mode & 0o111 ? 0o755 : 0o644,
          content,
          fingerprint: content ? fingerprint(content) : largeFileFingerprint(info),
        };
      }
    }
    const detail = storedFileChange({ path, before, after });
    return before?.fingerprint === after?.fingerprint && before?.mode === after?.mode
      ? { ...detail, patch: null, note: i18nT('core.the_file_content_is') }
      : detail;
  });
}

export function restoreChatFileVersion(sessionId: string, path: string, eventId: string) {
  return serialized(sessionId, async (owner) => {
    await owner.flushing?.catch(() => {});
    const version = fileChangeAt(owner, eventId, path).after;
    if (version && !version.stored) throw new Error(i18nT('core.file_contents_not_saved'));
    if (locked(owner, path) || owner.windows.length)
      throw new Error(i18nT('core.the_file_is_in_2'));
    if (!path.startsWith('share/')) throw new Error(i18nT('core.please_select_a_file'));
    await currentHistoryFile(sessionId, path);
    await sync(sessionId, owner, workspace, path);
    await flushed(sessionId, owner);
    const content = version
      ? (await readSnapshots(sessionId, owner, [version])).get(version.snapshot)!
      : null;
    await restore(sessionId, path, content, version?.mode ?? 0o644);
    await sync(sessionId, owner, { kind: 'restore' }, path);
    await flushed(sessionId, owner);
  });
}
