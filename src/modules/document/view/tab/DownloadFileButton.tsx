import { t as i18nT } from '../../../../core/protocol/i18n';
import { useState } from 'react';
import { ArrowDownTrayIcon as Download } from '@heroicons/react/24/outline';
import { DocumentToolbarButton } from '../../../../ui/DocumentToolbar';
import { Spinner } from '../../../../ui/Spinner';
import { showToast } from '../../../../ui/Toast';
import { errorMessage } from '../../../../core/protocol/contract';
import { parseRemoteNodeId } from '../../../../core/protocol/remote';
import { workspaceClient } from '../../../workspace/view';
import { remotesClient } from '../../../remotes/view';

export function DownloadFileButton({ entryId }: { entryId: string }) {
  const [busy, setBusy] = useState(false);
  const download = () => {
    const remote = parseRemoteNodeId(entryId);
    setBusy(true);
    (remote ? remotesClient.downloadFile(remote) : workspaceClient.downloadFile(entryId))
      .catch((cause: unknown) =>
        showToast({
          variant: 'error',
          title: i18nT('document.download_failed'),
          description: errorMessage(cause),
        }),
      )
      .finally(() => setBusy(false));
  };
  return (
    <DocumentToolbarButton
      label={i18nT('document.download')}
      disabled={busy || !window.nisyro}
      onClick={download}
    >
      {busy ? <Spinner size="xs" /> : <Download />}
    </DocumentToolbarButton>
  );
}
