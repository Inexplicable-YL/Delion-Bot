import { t as i18nT } from '../../../core/protocol/i18n';
import { createHash, randomUUID } from 'node:crypto';
import { hostPorts } from '../../../core/ports';
import type {
  RemoteBrowseResult,
  RemoteConnection,
  RemoteDraft,
  RemotePrepare,
  RemoteProbe,
  RemoteSetupProgress,
  RemoteSave,
  SshConfigHost,
} from '../contract';
import { remoteDraftSchema, remoteSaveSchema, withinRemotePath } from '../contract';
import {
  readPassword,
  storePassword,
  forgetPassword,
  hasSessionPassword,
} from '../../../core/remote/password';
import { closeHelper, prepareHelper } from '../../../core/remote/helper';
import { locateRemote, makeRemoteDirectory } from '../../../core/remote/operations';
import { sshConfigHosts } from './ssh-config';
import { probeRemote, type RemoteTarget } from '../../../core/remote/transport';

interface RemoteRow {
  id: string;
  label: string;
  host: string;
  port: number | null;
  key_path: string | null;
  remember_password: number | null;
  created_at: string;
}

let removeRemoteProject: ((projectId: string) => Promise<void> | void) | null = null;

function credentialRef(id: string, host: string, port: number | null): string {
  return createHash('sha256')
    .update(JSON.stringify([id, host, port]))
    .digest('hex');
}

const fromRow = (row: RemoteRow): RemoteConnection => ({
  id: row.id,
  label: row.label,
  host: row.host,
  port: row.port,
  keyPath: row.key_path,
  ...(row.remember_password != null && {
    rememberPassword: Boolean(row.remember_password),
    passwordAvailable:
      Boolean(row.remember_password) ||
      hasSessionPassword(credentialRef(row.id, row.host, row.port)),
  }),
  createdAt: row.created_at,
});

export function listRemotes(): RemoteConnection[] {
  const rows = hostPorts()
    .database()
    .prepare('SELECT * FROM remotes ORDER BY created_at')
    .all() as RemoteRow[];
  return rows.map(fromRow);
}

export function remoteById(id: string): RemoteConnection {
  const row = hostPorts().database().prepare('SELECT * FROM remotes WHERE id=?').get(id) as
    RemoteRow | undefined;
  if (!row) throw new Error(i18nT('remotes.remote_connection_does_not'));
  return fromRow(row);
}

export function targetOf(draft: RemoteDraft | RemoteConnection): RemoteTarget {
  const connection = 'remoteId' in draft && draft.remoteId ? remoteById(draft.remoteId) : draft;
  const { host, port = null, keyPath = null } = connection;
  if ('id' in connection && connection.rememberPassword !== undefined) {
    return { host, port, credentialRef: credentialRef(connection.id, host, port) };
  }
  return { host, port, keyPath };
}

export async function saveRemote(draft: RemoteSave): Promise<RemoteConnection> {
  const parsed = remoteSaveSchema.parse(draft);
  const { host, port = null, rememberPassword } = parsed;
  const previous = parsed.id ? remoteById(parsed.id) : null;
  const oldTarget = previous && targetOf(previous);
  const id = previous?.id ?? randomUUID();
  const nextCredentialRef = rememberPassword === undefined ? null : credentialRef(id, host, port);
  let pending: { ref: string; password: string; remember: boolean } | null = null;
  if (nextCredentialRef && rememberPassword !== undefined) {
    const password =
      parsed.password ??
      (oldTarget?.credentialRef === nextCredentialRef ? readPassword(nextCredentialRef) : null);
    if (!password) throw new Error(i18nT('remotes.password_required'));
    pending = { ref: nextCredentialRef, password, remember: rememberPassword };
  }
  const database = hostPorts().database();
  database.transaction(() => {
    database
      .prepare(
        `INSERT INTO remotes (id, label, host, port, key_path, remember_password, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET label=excluded.label, host=excluded.host, port=excluded.port,
      key_path=excluded.key_path, remember_password=excluded.remember_password`,
      )
      .run(
        id,
        parsed.label || host,
        host,
        port,
        parsed.keyPath || null,
        rememberPassword === undefined ? null : Number(rememberPassword),
        new Date().toISOString(),
      );
  })();
  if (pending) await storePassword(pending.ref, pending.password, pending.remember);
  if (oldTarget?.credentialRef && oldTarget.credentialRef !== nextCredentialRef)
    await forgetPassword(oldTarget.credentialRef);
  if (
    oldTarget?.credentialRef &&
    (parsed.password || oldTarget.credentialRef !== nextCredentialRef)
  )
    closeHelper(oldTarget);
  return remoteById(id);
}

export function registerRemoteProjectCleanup(
  cleanup: (projectId: string) => Promise<void> | void,
): void {
  removeRemoteProject = cleanup;
}

export async function removeRemote(id: string): Promise<void> {
  const target = targetOf(remoteById(id));
  const projects = hostPorts()
    .database()
    .prepare(`SELECT id FROM workspace_entries WHERE remote_id=? AND kind='project'`)
    .all(id) as { id: string }[];
  if (removeRemoteProject) for (const project of projects) await removeRemoteProject(project.id);
  if (target.credentialRef) {
    closeHelper(target);
    await forgetPassword(target.credentialRef);
  }
  hostPorts().database().prepare('DELETE FROM remotes WHERE id=?').run(id);
}

export function configHostCandidates(): SshConfigHost[] {
  const saved = new Set(listRemotes().map((connection) => connection.host));
  return sshConfigHosts().filter((host) => !saved.has(host.alias));
}

export async function probeConnection(draft: RemoteDraft): Promise<RemoteProbe> {
  const parsed = remoteDraftSchema.parse(draft);
  try {
    const probe = await probeRemote(targetOf(parsed));
    return { ok: true, message: `${probe.hostname} · ${probe.system} ${probe.machine}` };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

export async function prepareRemote(
  draft: RemoteDraft,
  onProgress?: (progress: RemoteSetupProgress) => void,
): Promise<RemotePrepare> {
  const parsed = remoteDraftSchema.parse(draft);
  const { ok, failure, home } = await prepareHelper(targetOf(parsed), onProgress);
  if (!ok) return { ok: false, message: failure ?? i18nT('remotes.unknown_reason'), home: null };
  onProgress?.({ step: 'ready', ok: true, detail: i18nT('remotes.helper_channel_is_ready') });
  return { ok: true, message: '', home };
}

export async function createRemoteDirectory(
  draft: RemoteDraft,
  parent: string,
  name: string,
): Promise<string> {
  const path = remoteJoin(parent.replace(/\/+$/, '') || '/', name);
  await makeRemoteDirectory(targetOf(remoteDraftSchema.parse(draft)), path);
  return path;
}

export function parentOf(path: string): string | null {
  const trimmed = path.replace(/\/+$/, '');
  if (!trimmed || trimmed === '/') return null;
  const cut = trimmed.lastIndexOf('/');
  return cut <= 0 ? '/' : trimmed.slice(0, cut);
}

export function remoteJoin(directory: string, name: string): string {
  return directory.endsWith('/') ? `${directory}${name}` : `${directory}/${name}`;
}

export const withinRemoteRoot = withinRemotePath;

export async function browseRemote(draft: RemoteDraft, path: string): Promise<RemoteBrowseResult> {
  const target = targetOf(remoteDraftSchema.parse(draft));
  const wanted = path.replace(/\/+$/, '') || '/';
  const location = await locateRemote(target, wanted);
  if (location.kind !== 'directory')
    throw new Error(i18nT('remotes.is_not_a_directory', { value0: wanted }));
  const directories = (location.entries ?? [])
    .filter((entry) => entry.directory)
    .map((entry) => ({
      name: entry.name,
      path: remoteJoin(wanted, entry.name),
      directory: true,
      size: null,
      modifiedAt: entry.modifiedAt,
    }))
    .sort((left, right) => left.name.localeCompare(right.name));
  return { path: wanted, parent: parentOf(wanted), directories };
}
