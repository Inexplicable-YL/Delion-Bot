import { t as i18nT } from '../../../core/protocol/i18n';
import { deleteSession } from '../../../core/agent/session/commands';
import { chatShareDirectory, insertSession, storeTitle } from '../../../core/agent/session/store';
import { hostPorts } from '../../../core/ports';
import { uploadAttachments } from '../../chat';
import { importWorkspaceFiles } from '../../workspace';
import type { LibraryUploadKind } from '../contract';

export async function uploadLibraryFiles(kind: LibraryUploadKind) {
  const { desktop, workspaceClient } = hostPorts();
  const owner = workspaceClient();
  if (!owner) return null;
  const paths = await desktop.pickFiles(owner);
  if (!paths.length) return null;

  const sessionId = insertSession(null);
  try {
    storeTitle(sessionId, i18nT('library.new_session'), true);
    const imported =
      kind === 'attachment'
        ? await uploadAttachments({ sessionId, paths })
        : importWorkspaceFiles(chatShareDirectory(sessionId), paths).map(({ id }) => id);
    return { sessionId, paths: imported };
  } catch (error) {
    await deleteSession(sessionId);
    throw error;
  }
}
