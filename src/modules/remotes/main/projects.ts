import { t as i18nT } from '../../../core/protocol/i18n';
import { randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import { z } from 'zod';
import { hostPorts, type Projects } from '../../../core/ports';
import { locateRemote } from '../../../core/remote/operations';
import { parseRemoteNodeId, type RemoteProject } from '../../../core/protocol/remote';
import { remoteById, targetOf } from './api';

export type RemoteRoot = { id: string; path: string; remoteId: string };

const projectColumns = 'id, name, local_path AS path, remote_id AS remoteId';

function remoteRoots(): RemoteRoot[] {
  return hostPorts()
    .database()
    .prepare(
      `SELECT id, local_path AS path, remote_id AS remoteId FROM workspace_entries
       WHERE remote_id IS NOT NULL AND kind='project' AND local_path IS NOT NULL`,
    )
    .all() as RemoteRoot[];
}

const underRemoteRoot = (root: string, path: string) => {
  const base = root.replace(/\/+$/, '');
  return path === base || path.startsWith(`${base}/`);
};

export function remoteProjectOf(id: string): RemoteRoot | null {
  const roots = remoteRoots();
  const byId = roots.find((root) => root.id === id);
  if (byId) return byId;
  const node = parseRemoteNodeId(id);
  if (node) {
    const owner = roots.find((root) => root.id === node.projectId);
    return owner && underRemoteRoot(owner.path, node.path) ? owner : null;
  }
  const normalized = id.replace(/\\/g, '/');
  const matches = roots.filter((root) => underRemoteRoot(root.path, normalized));
  if (matches.length > 1) throw new Error(i18nT('remotes.the_remote_path_belongs'));
  return matches[0] ?? null;
}

export const projectsPort: Projects = {
  find: (id) =>
    (hostPorts()
      .database()
      .prepare(
        "SELECT name, local_path AS path FROM workspace_entries WHERE id=? AND kind='project'",
      )
      .get(id) as { name: string; path: string | null } | undefined) ?? null,
  local: () =>
    hostPorts()
      .database()
      .prepare(
        "SELECT id, name, local_path AS path FROM workspace_entries WHERE kind='project' AND remote_id IS NULL AND local_path IS NOT NULL ORDER BY name",
      )
      .all() as { id: string; name: string; path: string }[],
  remoteOf(id) {
    const root = remoteProjectOf(id);
    if (!root) return null;
    const connection = remoteById(root.remoteId);
    return { ...root, label: connection.label, target: targetOf(connection) };
  },
};

export async function importRemoteProject(
  remoteId: unknown,
  path: unknown,
  name?: unknown,
): Promise<RemoteProject> {
  const connection = remoteById(z.string().uuid().parse(remoteId));
  const remotePath = z
    .string()
    .min(1)
    .max(4096)
    .refine((value) => value.startsWith('/') && !value.includes('\0'), {
      message: i18nT('remotes.the_remote_project_path'),
    })
    .parse(path)
    .replace(/\/+$/, '');
  const projectName = z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .parse(name || undefined);
  const location = await locateRemote(targetOf(connection), remotePath);
  if (location.kind !== 'directory')
    throw new Error(i18nT('remotes.the_remote_directory_does', { value0: remotePath }));
  const database = hostPorts().database();
  const existing = database
    .prepare(
      `SELECT ${projectColumns} FROM workspace_entries WHERE remote_id=? AND local_path=? AND kind='project'`,
    )
    .get(connection.id, remotePath) as RemoteProject | undefined;
  if (existing) return existing;
  const id = randomUUID();
  const label = projectName ?? (posix.basename(remotePath) || remotePath);
  database
    .prepare(
      `INSERT INTO workspace_entries (id, parent_id, name, kind, local_path, remote_id, updated_at)
       VALUES (?, NULL, ?, 'project', ?, ?, ?)`,
    )
    .run(id, label, remotePath, connection.id, new Date().toISOString());
  return { id, name: label };
}
