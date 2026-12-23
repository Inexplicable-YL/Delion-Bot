import { t as i18nT } from '../../protocol/i18n';
import { mkdirSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { hostPorts } from '../../ports';
import { documentJobsDirectory } from '../../capabilities/documents';
import type { PermissionMode } from '../../protocol/agent';
import type { RemoteTarget } from '../../remote/transport';
import {
  chatSessionDirectory,
  chatShareDirectory,
  readPermissionMode,
  row,
  sessionCwd,
  type SessionRow,
} from '../session/store';
export type ExecutionMode = PermissionMode;
export type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access';

export interface ScopedDirectory {
  host: string;
  alias?: string;
  remote?: RemoteTarget;
  external?: boolean;
}

export interface SessionPolicy {
  mode: ExecutionMode;
  sandbox: SandboxMode;
  cwd: string;
  directories: ScopedDirectory[];
  writableRoots: string[];
  protectedRoots?: readonly string[];
}

export function ownerRow(meta: SessionRow): SessionRow {
  return meta.parent_id ? row(meta.parent_id) : meta;
}

export function executionMode(meta: SessionRow): ExecutionMode {
  return readPermissionMode(ownerRow(meta).id);
}

export function resolvePolicy(
  meta: SessionRow,
  mode: ExecutionMode = executionMode(meta),
): SessionPolicy {
  const owner = ownerRow(meta);
  const directories = scopedDirectories(meta);
  const cwd =
    directories[0]?.host ??
    (owner.project_id ? sessionCwd(owner.project_id, null) : chatSessionDirectory(owner.id));
  const documentDirectory = documentJobsDirectory(owner.id);
  if (!directories[0]?.remote) mkdirSync(documentDirectory, { recursive: true, mode: 0o700 });
  return {
    mode,
    sandbox:
      mode === 'plan' ? 'read-only' : mode === 'full' ? 'danger-full-access' : 'workspace-write',
    cwd,
    directories,
    writableRoots: [
      ...directories.map(({ host }) => host),
      ...(!directories[0]?.remote && mode !== 'plan' ? [documentDirectory] : []),
    ],
  };
}

export function fullAccess(meta: SessionRow): boolean {
  return executionMode(meta) === 'full';
}

function covers(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function resolvedPath(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
}

export function scopedDirectories(meta: SessionRow): ScopedDirectory[] {
  const owner = ownerRow(meta);
  const { paths, projects } = hostPorts();
  const remote = owner.project_id ? projects.remoteOf(owner.project_id) : null;
  if (remote) return [{ host: remote.path, remote: remote.target }];
  mkdirSync(paths.storage(), { recursive: true });
  const storage = realpathSync.native(paths.storage());
  const application = resolvedPath(paths.applicationCode?.() ?? paths.bundled('scopedfs'));
  const blocked = [
    application,
    paths.userData(),
    join(storage, 'chat-sessions'),
    join(storage, 'chat-share'),
    join(paths.home(), '.nisyro'),
    join(paths.temp(), 'nisyro-document-reading'),
    ...(process.platform === 'linux' ? ['/dev', '/proc', '/sys', '/run'] : []),
    ...(process.platform === 'darwin' ? ['/dev', '/System'] : []),
  ].map(resolvedPath);
  if (owner.project_id) {
    const path = sessionCwd(owner.project_id, null);
    const host = realpathSync.native(path).replaceAll('\\', '/');
    if (blocked.some((path) => covers(path, host) || covers(host, path))) return [];
    return [{ host, ...(host !== path && { alias: path }) }];
  }
  return [
    { path: chatSessionDirectory(owner.id), directory: 'chat-sessions' },
    { path: chatShareDirectory(owner.id), directory: 'chat-share' },
  ].map(({ path, directory }) => {
    const host = realpathSync.native(path).replaceAll('\\', '/');
    if (
      relative(host, join(storage, directory, owner.id)) !== '' ||
      !statSync(host).isDirectory() ||
      covers(application, host) ||
      covers(host, application)
    )
      throw new Error(i18nT('core.chat_file_directory_is'));
    return { host, ...(host !== path && { alias: path }) };
  });
}
