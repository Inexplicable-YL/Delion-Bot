import { t as i18nT } from '../../../../core/protocol/i18n';
import { useQuery } from '@tanstack/react-query';
import { errorMessage } from '../../../../core/protocol/contract';
import type { TabId } from '../../../../core/protocol/workbench';
import { Button } from '../../../../ui/Button';
import { DocumentCloseButton } from '../../../../ui/DocumentToolbar';
import { Spinner } from '../../../../ui/Spinner';
import { showToast } from '../../../../ui/Toast';
import { useDocumentDrafts } from '../edit/drafts';
import { useDocumentHost } from './DocumentHost';
import { EditorSurface } from './EditorSurface';
import { ViewerSurface } from './ViewerSurface';
import { parseDocumentTabId } from './tab-id';

export function DocumentTab({ tabId, groupId }: { tabId: TabId; groupId: string }) {
  const host = useDocumentHost();
  const entryId = parseDocumentTabId(tabId)?.entryId;
  const hasDraft = useDocumentDrafts((state) => !!(entryId && state.drafts[entryId]));
  const query = useQuery({
    queryKey: ['preview', tabId],
    queryFn: () => host.loadDocument(tabId),
    networkMode: 'always',
    enabled: !!entryId && !hasDraft,
    refetchOnWindowFocus: false,
    gcTime: 0,
  });
  const retry = () =>
    void query.refetch().then((result) => {
      if (result.isError && result.data)
        showToast({
          variant: 'error',
          title: i18nT('document.rereading_file_failed'),
          description: errorMessage(result.error),
        });
    });
  const doc = query.data;
  if (hasDraft || doc?.content.text !== undefined)
    return <EditorSurface tabId={tabId} groupId={groupId} initialContent={doc?.content} />;
  if (doc) return <ViewerSurface tabId={tabId} groupId={groupId} doc={doc} onRefresh={retry} />;
  return (
    <>
      {host.onClose && (
        <div className="flex min-h-row-regular shrink-0 items-center justify-end px-app py-3">
          <DocumentCloseButton onClick={host.onClose} />
        </div>
      )}
      <div className="flex min-h-0 min-w-0 flex-1 items-center justify-center p-6 text-ui-body text-ink-2">
        {!entryId ? (
          <>
            {i18nT('document.invalid_document_tag')}
            {tabId}
          </>
        ) : query.isError && !query.isFetching ? (
          <div role="alert" className="min-w-0">
            <p className="break-words">{errorMessage(query.error)}</p>
            <Button variant="ghost" onClick={retry}>
              {i18nT('document.retry')}
            </Button>
          </div>
        ) : (
          <>
            <Spinner className="mr-2" />
            {i18nT('document.opening')}
          </>
        )}
      </div>
    </>
  );
}
