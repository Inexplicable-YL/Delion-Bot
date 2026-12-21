import { t as i18nT } from '../../../../core/protocol/i18n';
import { useState, type ReactNode } from 'react';
import {
  ArrowDownTrayIcon as Download,
  ArrowTopRightOnSquareIcon as ExternalLink,
} from '@heroicons/react/24/outline';
import { DocumentToolbarButton } from '../../../../ui/DocumentToolbar';
import { Spinner } from '../../../../ui/Spinner';
import { showToast } from '../../../../ui/Toast';
import { errorMessage } from '../../../../core/protocol/contract';
import { parseRemoteNodeId } from '../../../../core/protocol/remote';
import { workspaceClient } from '../../../workspace/view';
import { remotesClient } from '../../../remotes/view';

export function FileActions({ entryId, download }: { entryId: string; download?: ReactNode }) {
  return (
    <>
      <FileActionButton entryId={entryId} action="openFile" />
      {download ?? <FileActionButton entryId={entryId} action="downloadFile" />}
    </>
  );
}

function FileActionButton({
  entryId,
  action,
}: {
  entryId: string;
  action: 'openFile' | 'downloadFile';
}) {
  const [busy, setBusy] = useState(false);
  const open = action === 'openFile';
  const Icon = open ? ExternalLink : Download;
  const run = () => {
    const remote = parseRemoteNodeId(entryId);
    setBusy(true);
    (remote ? remotesClient[action](remote) : workspaceClient[action](entryId))
      .catch((cause: unknown) =>
        showToast({
          variant: 'error',
          title: open ? i18nT('document.open_failed') : i18nT('document.download_failed'),
          description: errorMessage(cause),
        }),
      )
      .finally(() => setBusy(false));
  };
  return (
    <DocumentToolbarButton
      label={open ? i18nT('workspace.open_with_default_app') : i18nT('document.download')}
      disabled={busy || !window.nisyro}
      onClick={run}
    >
      {busy ? <Spinner size="xs" /> : <Icon />}
    </DocumentToolbarButton>
  );
}
