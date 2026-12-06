import { lstatSync, readFileSync, type Stats } from 'node:fs';
import { lstat, readFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { pathsIn } from './changes';
import type { AgentActor } from './chat-files';
import * as git from './project-git';
import {
  inside,
  lock,
  locked,
  logFailure,
  newEntry,
  notFound,
  projectDirectory,
  projectFileKey,
  prune,
  readState,
  record,
  repositoryOf,
  resourceDirectory,
  sameState,
  saveHistory,
  serialized,
  slash,
  stateOf,
  STORED_BYTE_LIMIT,
  tracked,
  versionFor,
  type Before,
  type History,
  type Owner,
  type ProjectChangeSource,
  type State,
  type UserFileOperation,
} from './project-history';

const FILE_LIMIT = 10_000;
const readOnlyTools = new Set([
  'read',
  'read_skill',
  'ls',
  'grep',
  'find',
  'web_search',
  'web_fetch',
  'session_search',
  'session_read',
  'task',
  'task_output',
  'task_list',
  'task_stop',
  'ask_user',
  'exit_plan_mode',
]);
const pathTools = new Set(['write', 'edit', 'delete', 'mkdir', 'download_file']);

type Captured = { kind: 'file'; state: State | null } | { kind: 'directory' };

type WindowStart =
  | { kind: 'git'; head: string | null; states: Map<string, State | null> }
  | { kind: 'files'; stats: Map<string, Stats> }
  | { kind: 'none' };

const statKey = (info: Stats | undefined) => info && `${info.size}:${info.mtimeMs}:${info.ctimeMs}`;

const toolEnds = new Map<string, Map<string, () => Promise<void>>>();

function captureSync(file: string): Captured {
  let info: Stats;
  try {
    info = lstatSync(file);
  } catch {
    return { kind: 'file', state: null };
  }
  if (info.isDirectory()) return { kind: 'directory' };
  if (!info.isFile()) return { kind: 'file', state: null };
  return {
    kind: 'file',
    state: stateOf(info, info.size <= STORED_BYTE_LIMIT ? readFileSync(file) : null),
  };
}

async function capture(file: string): Promise<Captured> {
  const info = await lstat(file).catch(notFound);
  if (info?.isDirectory()) return { kind: 'directory' };
  return { kind: 'file', state: await readState(file) };
}

async function moveHistories(
  projectId: string,
  owner: Owner,
  from: string,
  to: string,
  source: ProjectChangeSource,
) {
  const directory = projectDirectory(projectId);
  const moved = [...owner.histories!.values()].filter(
    ({ resource }) => resource === from || resource.startsWith(`${from}/`),
  );
  const fileMoved = !moved.length && (await lstat(join(directory, to)).catch(notFound))?.isFile();
  for (const history of fileMoved
    ? [{ version: 1 as const, resource: from, entries: [] }]
    : moved) {
    const resource = to + history.resource.slice(from.length);
    const target = owner.histories!.get(resource);
    const entries = [...(target?.entries ?? []), ...history.entries].sort(
      (left, right) => left.timestamp - right.timestamp,
    );
    const snapshots = new Map<string, Buffer>();
    const oldDirectory = resourceDirectory(projectId, history.resource);
    for (const { after } of history.entries)
      if (after?.stored && !snapshots.has(after.snapshot))
        snapshots.set(after.snapshot, await readFile(join(oldDirectory, after.snapshot)));
    const merged: History = { version: 1, resource, entries };
    const state = await readState(join(directory, resource));
    if (state) entries.push(newEntry(Date.now(), source, versionFor(merged, state, snapshots)));
    await saveHistory(projectId, owner, merged, snapshots);
    if (history.entries.length)
      await saveHistory(projectId, owner, { ...history, entries: [] }, new Map());
  }
}

async function recordScope(
  projectId: string,
  owner: Owner,
  resource: string,
  captured: Captured,
  source: ProjectChangeSource,
  finished?: Captured,
) {
  const directory = projectDirectory(projectId);
  const file = join(directory, resource);
  const current = finished ?? (await capture(file));
  if (captured.kind === 'file' && current.kind === 'file') {
    const before: Before = { kind: 'state', state: captured.state };
    await record(projectId, owner, resource, before, current.state, source);
    return;
  }
  for (const history of [...owner.histories!.values()])
    if (history.resource.startsWith(`${resource}/`))
      await record(
        projectId,
        owner,
        history.resource,
        { kind: 'unknown' },
        await readState(join(directory, history.resource)),
        source,
      );
}

export function userProjectWrite<T>(
  paths: string[],
  work: () => T,
  operation?: UserFileOperation,
): T {
  const keys = paths.flatMap((path) => {
    const key = projectFileKey(path);
    return key ? [key] : [];
  });
  if (!keys.length) return work();
  const source: ProjectChangeSource = operation ? { kind: 'user', operation } : { kind: 'user' };
  const moving =
    (operation === 'rename' || operation === 'move') &&
    keys.length === 2 &&
    keys[0]!.projectId === keys[1]!.projectId;
  const captures = keys.map((key) => ({
    ...key,
    captured: captureSync(join(projectDirectory(key.projectId), key.resource)),
    unlock: lock(key.projectId, key.resource),
  }));
  const release = () => {
    const finished = captures.map(({ projectId, resource }) =>
      captureSync(join(projectDirectory(projectId), resource)),
    );
    for (const { unlock } of captures) unlock();
    const [from, to] = captures;
    const tasks = moving
      ? [
          serialized(from!.projectId, (owner) =>
            moveHistories(from!.projectId, owner, from!.resource, to!.resource, source),
          ),
        ]
      : captures.map(({ projectId, resource, captured }, index) =>
          serialized(projectId, (owner) =>
            recordScope(projectId, owner, resource, captured, source, finished[index]),
          ),
        );
    for (const task of tasks) void task.catch(logFailure);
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

async function statFiles(directory: string) {
  const paths = (await pathsIn(directory))
    .map((path) => slash(relative(directory, resolve(directory, path))))
    .filter(tracked);
  if (paths.length > FILE_LIMIT) throw new Error('项目文件超过 10,000 个，未记录命令改动');
  const stats = new Map<string, Stats>();
  for (const path of paths) {
    const info = await lstat(join(directory, path)).catch(notFound);
    if (info?.isFile()) stats.set(path, info);
  }
  return stats;
}

async function startWindow(projectId: string, owner: Owner): Promise<WindowStart> {
  const directory = projectDirectory(projectId);
  const repository = await repositoryOf(projectId, owner);
  if (!repository) return { kind: 'files', stats: await statFiles(directory) };
  const head = await git.gitHead(directory);
  const dirty = (await git.gitDirtyPaths(directory, repository)).filter(tracked);
  if (dirty.length > FILE_LIMIT) throw new Error('未提交的文件超过 10,000 个，未记录命令改动');
  const states = new Map<string, State | null>();
  for (const resource of dirty) states.set(resource, await readState(join(directory, resource)));
  return { kind: 'git', head, states };
}

async function closeWindow(projectId: string, owner: Owner, actor: AgentActor, start: WindowStart) {
  if (start.kind === 'none') return;
  const directory = projectDirectory(projectId);
  if (start.kind === 'files') {
    const stats = await statFiles(directory);
    for (const resource of [...new Set([...start.stats.keys(), ...stats.keys()])].sort()) {
      const started = start.stats.get(resource);
      if (locked(owner, resource) || statKey(started) === statKey(stats.get(resource))) continue;
      const before: Before = !started
        ? { kind: 'state', state: null }
        : owner.histories!.has(resource)
          ? { kind: 'unknown' }
          : { kind: 'state', state: stateOf(started, null) };
      await record(
        projectId,
        owner,
        resource,
        before,
        await readState(join(directory, resource)),
        actor,
      );
    }
    return;
  }
  const repository = await repositoryOf(projectId, owner);
  if (!repository) return;
  const head = await git.gitHead(directory);
  const dirty = new Set((await git.gitDirtyPaths(directory, repository)).filter(tracked));
  for (const resource of [...new Set([...start.states.keys(), ...dirty])].sort()) {
    if (locked(owner, resource) || (!dirty.has(resource) && head !== start.head)) continue;
    const after = await readState(join(directory, resource));
    const before: Before = start.states.has(resource)
      ? { kind: 'state', state: start.states.get(resource)! }
      : { kind: 'head', head: start.head };
    if (before.kind === 'state' && sameState(before.state, after)) continue;
    await record(projectId, owner, resource, before, after, actor);
  }
  await prune(projectId, owner);
}

export async function openProjectWindow(
  projectId: string,
  actor: AgentActor,
): Promise<() => Promise<void>> {
  const start = await serialized(projectId, (owner) => startWindow(projectId, owner)).catch(
    (error: unknown): WindowStart => {
      logFailure(error);
      return { kind: 'none' };
    },
  );
  let closing: Promise<void> | undefined;
  return () =>
    (closing ??= serialized(projectId, (owner) =>
      closeWindow(projectId, owner, actor, start),
    ).catch(logFailure));
}

function toolResource(projectId: string, cwd: string, raw: string): string | null {
  const directory = projectDirectory(projectId);
  const path = raw.replaceAll('\\', '/');
  const virtual = /^\/project(?:\/|$)/.exec(path);
  const absolute = virtual ? join(directory, path.slice(virtual[0].length)) : resolve(cwd, raw);
  if (!inside(directory, absolute)) return null;
  const resource = slash(relative(directory, absolute));
  return tracked(resource) ? resource : null;
}

export async function beginProjectTool(
  projectId: string,
  cwd: string,
  actor: AgentActor,
  call: { toolName: string; toolCallId: string; input: Record<string, unknown> },
): Promise<void> {
  if (readOnlyTools.has(call.toolName)) return;
  let end: () => Promise<void>;
  if (pathTools.has(call.toolName)) {
    const resource =
      typeof call.input.path === 'string' ? toolResource(projectId, cwd, call.input.path) : null;
    if (!resource) return;
    const captured = await capture(join(projectDirectory(projectId), resource));
    const unlock = lock(projectId, resource);
    end = () => {
      unlock();
      return serialized(projectId, (owner) =>
        recordScope(projectId, owner, resource, captured, actor),
      ).catch(logFailure);
    };
  } else end = await openProjectWindow(projectId, actor);
  const ends = toolEnds.get(actor.sessionId) ?? new Map<string, () => Promise<void>>();
  ends.set(call.toolCallId, end);
  toolEnds.set(actor.sessionId, ends);
}

export async function endProjectTool(sessionId: string, toolCallId: string): Promise<void> {
  const end = toolEnds.get(sessionId)?.get(toolCallId);
  toolEnds.get(sessionId)?.delete(toolCallId);
  await end?.();
}

export async function endProjectTools(sessionId: string): Promise<void> {
  const ends = [...(toolEnds.get(sessionId)?.values() ?? [])];
  toolEnds.delete(sessionId);
  await Promise.all(ends.map((end) => end()));
}
