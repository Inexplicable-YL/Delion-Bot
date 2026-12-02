import { randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import { z } from 'zod';
import { hostPorts, type Projects } from '../../../core/ports';
import { locateRemote } from '../../../core/remote/operations';
import { remoteById, targetOf } from '../../remotes';
import { parseRemoteNodeId } from '../../remotes/contract';
import type { WorkspaceEntry } from '../contract';
import { entryColumns, nameSchema } from './fields';

type RemoteRoot = { id: string; path: string; remoteId: string };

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
  if (matches.length > 1) throw new Error('远端路径同时属于多个项目，无法确定归属');
  return matches[0] ?? null;
}

export const workspaceProjects: Projects = {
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
): Promise<WorkspaceEntry> {
  const connection = remoteById(z.string().uuid().parse(remoteId));
  const remotePath = z
    .string()
    .min(1)
    .max(4096)
    .refine((value) => value.startsWith('/') && !value.includes('\0'), {
      message: '远端项目路径必须是绝对路径',
    })
    .parse(path)
    .replace(/\/+$/, '');
  const projectName = nameSchema.optional().parse(name || undefined);
  const location = await locateRemote(targetOf(connection), remotePath);
  if (location.kind !== 'directory') throw new Error(`远端目录不存在：${remotePath}`);
  const database = hostPorts().database();
  const columns = `${entryColumns}, local_path AS path`;
  const existing = database
    .prepare(
      `SELECT ${columns} FROM workspace_entries WHERE remote_id=? AND local_path=? AND kind='project'`,
    )
    .get(connection.id, remotePath) as WorkspaceEntry | undefined;
  if (existing) return existing;
  const id = randomUUID();
  database
    .prepare(
      `INSERT INTO workspace_entries (id, parent_id, name, kind, local_path, remote_id, updated_at)
       VALUES (?, NULL, ?, 'project', ?, ?, ?)`,
    )
    .run(
      id,
      projectName ?? (posix.basename(remotePath) || remotePath),
      remotePath,
      connection.id,
      new Date().toISOString(),
    );
  return database
    .prepare(`SELECT ${columns} FROM workspace_entries WHERE id=?`)
    .get(id) as WorkspaceEntry;
}
