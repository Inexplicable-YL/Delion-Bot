import { t as i18nT } from '../../../core/protocol/i18n';
import { lstatSync, mkdirSync, statSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { chatSessionDirectory, row } from '../../../core/agent/session/store';
import { hostPorts } from '../../../core/ports';
import { importWorkspaceFiles } from '../../workspace';

function sessionUploads(id: string) {
  const session = row(id);
  if (session.project_id || session.parent_id) throw new Error(i18nT('chat.this_session_does_not'));
  const directory = chatSessionDirectory(id);
  if (!lstatSync(directory).isDirectory())
    throw new Error(i18nT('chat.attachment_directory_is_unavailable'));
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
    throw new Error(i18nT('chat.please_select_a_readable'));
  mkdirSync(uploads, { recursive: true });
  if (!lstatSync(uploads).isDirectory())
    throw new Error(i18nT('chat.attachment_directory_is_unavailable'));
  return importWorkspaceFiles(uploads, sources).map(({ id }) => id);
}

export async function sessionUploadPath(sessionId: string, path: string) {
  const uploads = sessionUploads(sessionId);
  if (!lstatSync(uploads).isDirectory())
    throw new Error(i18nT('chat.attachment_directory_is_unavailable'));
  const [root, source] = await Promise.all([realpath(uploads), realpath(path)]);
  const within = relative(root, source);
  if (!within || isAbsolute(within) || within === '..' || within.startsWith(`..${sep}`))
    throw new Error(i18nT('chat.please_select_an_attachment'));
  return source;
}

export async function removeUpload({ sessionId, path }: { sessionId: string; path: string }) {
  const source = await sessionUploadPath(sessionId, path);
  if (!lstatSync(source).isFile()) throw new Error(i18nT('chat.please_select_file'));
  await hostPorts().desktop.trash(source);
}
