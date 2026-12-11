import { lstatSync, mkdirSync, statSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { chatSessionDirectory, row } from '../../../core/agent/session/store';
import { hostPorts } from '../../../core/ports';
import { importWorkspaceFiles } from '../../workspace';

function sessionUploads(id: string) {
  const session = row(id);
  if (session.project_id || session.parent_id) throw new Error('此会话不支持上传附件');
  const directory = chatSessionDirectory(id);
  if (!lstatSync(directory).isDirectory()) throw new Error('附件目录不可用');
  return join(directory, 'uploads');
}

export async function uploadAttachments({
  sessionId,
  paths,
}: {
  sessionId: string;
  paths?: string[];
}) {
  const uploads = sessionUploads(sessionId);
  const owner = hostPorts().workspaceClient();
  const sources = paths ?? (owner ? await hostPorts().desktop.pickFiles(owner) : []);
  if (!sources.length) return [];
  if (
    sources.some(
      (path) => !isAbsolute(path) || !statSync(path, { throwIfNoEntry: false })?.isFile(),
    )
  )
    throw new Error('请选择可读取的文件');
  mkdirSync(uploads, { recursive: true });
  if (!lstatSync(uploads).isDirectory()) throw new Error('附件目录不可用');
  return importWorkspaceFiles(uploads, sources).map(({ id }) => id);
}

export async function sessionUploadPath(sessionId: string, path: string) {
  const uploads = sessionUploads(sessionId);
  if (!lstatSync(uploads).isDirectory()) throw new Error('附件目录不可用');
  const [root, source] = await Promise.all([realpath(uploads), realpath(path)]);
  const within = relative(root, source);
  if (!within || isAbsolute(within) || within === '..' || within.startsWith(`..${sep}`))
    throw new Error('请选择当前会话的附件');
  return source;
}

export async function removeUpload({ sessionId, path }: { sessionId: string; path: string }) {
  const source = await sessionUploadPath(sessionId, path);
  if (!lstatSync(source).isFile()) throw new Error('请选择文件');
  await hostPorts().desktop.trash(source);
}
