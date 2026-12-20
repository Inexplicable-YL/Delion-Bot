import { t as i18nT } from '../../../core/protocol/i18n';
import { readFile, stat } from 'node:fs/promises';
import { posix, resolve } from 'node:path';
import { fullAccess } from '../../../core/agent/sandbox/mode';
import {
  readScopedReference,
  scopedPromptPath,
  scopedReferencePath,
} from '../../../core/agent/sandbox/scoped-files';
import { chatReferencePath, locateSessionFile } from '../../../core/agent/session/files';
import { isRemoteSession, row, sessionCwd } from '../../../core/agent/session/store';
import { hostPorts } from '../../../core/ports';
import { isTextContent, TEXT_PREVIEW_MAX_BYTES } from '../../../core/protocol/files';
import { readRemoteRange, statRemoteFile } from '../../../core/remote/operations';
import { helperSession } from '../../../core/remote/helper';
import { openInVsCode } from '../../workspace';

function referenceFile(sessionId: string, path: string) {
  const meta = row(sessionId);
  const remote = meta.project_id ? hostPorts().projects.remoteOf(meta.project_id) : null;
  if (!fullAccess(meta))
    return {
      path: scopedReferencePath(meta, path),
      target: remote?.target ?? null,
      scoped: { meta, path },
    };
  const chatPath = chatReferencePath(meta, path);
  if (chatPath) return { path: chatPath, target: null };
  const cwd = sessionCwd(meta.project_id, meta.cwd);
  if (remote) return { path: posix.resolve(cwd, path), target: remote.target };
  return { path: resolve(cwd, path), target: null };
}

export function referenceFilePath(sessionId: string, path: string): string {
  return referenceFile(sessionId, path).path;
}

export async function referenceFileInfo(sessionId: string, path: string) {
  const file = referenceFile(sessionId, path);
  const directory = file.scoped
    ? (await readScopedReference(file.scoped.meta, file.scoped.path, 'stat')).kind === 'directory'
    : file.target
      ? ((await helperSession(file.target).stat([file.path]))[0]?.directory ?? false)
      : (await stat(file.path)).isDirectory();
  return { path: file.path, directory };
}

export async function openReferenceDirectory(sessionId: string, path: string): Promise<void> {
  const meta = row(sessionId);
  const directory =
    path.endsWith('/') && !isRemoteSession(meta) ? scopedPromptPath(meta, path) : null;
  const file = directory
    ? { path: resolve(directory), target: null }
    : referenceFile(sessionId, path);
  if (file.target) throw new Error(i18nT('chat.remote_folder_cannot_be'));
  if (!(await stat(file.path)).isDirectory()) throw new Error(i18nT('chat.please_select_a_folder'));
  await hostPorts().desktop.open(file.path);
}

export async function pickReferenceFolder(sessionId: string): Promise<string | null> {
  const meta = row(sessionId);
  if (isRemoteSession(meta)) throw new Error(i18nT('chat.remote_project_cannot_reference_2'));
  const owner = hostPorts().workspaceClient();
  if (!owner) return null;
  const [picked] = await hostPorts().desktop.pickFiles(owner, 'directory');
  if (!picked) return null;
  const path = `${(process.platform === 'win32' ? picked.replaceAll('\\', '/') : picked).replace(/\/+$/, '')}/`;
  const directory = scopedPromptPath(meta, path);
  if (!directory) throw new Error(i18nT('chat.this_folder_cannot_be'));
  return directory;
}

export async function readReferenceFile(sessionId: string, path: string): Promise<string> {
  const file = referenceFile(sessionId, path);
  if (file.scoped) {
    const result = await readScopedReference(file.scoped.meta, file.scoped.path, 'read');
    const bytes = Buffer.from(result.data ?? '', 'base64');
    if (!isTextContent(bytes)) throw new Error(i18nT('chat.only_supports_copying_the'));
    return bytes.toString('utf8');
  }
  const info = file.target ? await statRemoteFile(file.target, file.path) : await stat(file.path);
  if ('isFile' in info && !info.isFile()) throw new Error(i18nT('chat.please_select_file'));
  if ((info.size ?? 0) > TEXT_PREVIEW_MAX_BYTES) throw new Error(i18nT('chat.file_exceeds_50_mb'));
  const bytes = file.target
    ? await readRemoteRange(file.target, file.path, 0, TEXT_PREVIEW_MAX_BYTES)
    : await readFile(file.path);
  if (!isTextContent(bytes)) throw new Error(i18nT('chat.only_supports_copying_the'));
  return bytes.toString('utf8');
}

export async function openReferenceInVsCode(sessionId: string, path: string): Promise<void> {
  const file = referenceFile(sessionId, path);
  if (file.scoped) await readScopedReference(file.scoped.meta, file.scoped.path, 'stat');
  return file.target
    ? openInVsCode(file.path, `ssh-remote+${file.target.host}`)
    : openInVsCode(locateSessionFile(sessionId, path));
}
