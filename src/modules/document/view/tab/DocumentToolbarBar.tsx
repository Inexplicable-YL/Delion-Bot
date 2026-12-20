import { t as i18nT } from '../../../../core/protocol/i18n';
import type { ReactNode } from 'react';
import {
  DocumentToolbar,
  type DocumentFind,
  type DocumentMode,
} from '../../../../ui/DocumentToolbar';
import { showToast } from '../../../../ui/Toast';
import { errorMessage } from '../../../../core/protocol/contract';
import { parseRemoteNodeId, type DocumentContent } from '../../../workspace/contract';
import {
  isChatStoragePath,
  useWorkspaceStore,
  workspaceClient,
  workspaceEntryPath,
} from '../../../workspace/view';
import { useDocumentHost } from './DocumentHost';

export function DocumentToolbarBar({
  content,
  entryId,
  mode,
  onModeChange,
  previewLabel,
  controls,
  actions,
  find,
}: {
  content: DocumentContent;
  entryId: string | null;
  mode?: DocumentMode;
  onModeChange?: (mode: DocumentMode) => void;
  previewLabel?: string;
  controls?: ReactNode;
  actions?: ReactNode;
  find?: DocumentFind;
}) {
  const { onClose, title } = useDocumentHost();
  const entries = useWorkspaceStore((state) => state.workspace.entries);
  const directory = useWorkspaceStore((state) => state.workspace.directory);
  const path = entryId ? workspaceEntryPath(entries, entryId) : [];
  const openInFolder =
    entryId && !parseRemoteNodeId(entryId) && !isChatStoragePath(directory, entryId)
      ? () => {
          if (window.nisyro)
            void workspaceClient.openLocal(entryId).catch((cause: unknown) =>
              showToast({
                variant: 'error',
                title: i18nT('document.failed_to_open_the'),
                description: errorMessage(cause),
              }),
            );
        }
      : undefined;

  return (
    <DocumentToolbar
      title={title}
      path={path.length ? path : [content.title]}
      {...(mode === undefined ? {} : { mode })}
      onModeChange={onModeChange}
      previewLabel={previewLabel}
      onOpenInFolder={openInFolder}
      controls={controls}
      actions={actions}
      find={find}
      onClose={onClose}
    />
  );
}
