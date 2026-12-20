import { t as i18nT } from '../../../../core/protocol/i18n';
import { lazy, Suspense, type CSSProperties, type ReactNode } from 'react';
import type { DocumentFind } from '../../../../ui/DocumentToolbar';
import type { TabId } from '../../../../core/protocol/workbench';
import { DownloadFileButton } from './DownloadFileButton';
import { useDocumentHost, useDocumentLocked, type LoadedDocument } from './DocumentHost';
import { OfficeExportBanner, OfficePromptCard } from '../viewers/OfficePrompt';
import { documentScrollOf, rememberDocumentScroll } from './view-state';
import { DocumentToolbarBar } from './DocumentToolbarBar';
import { parseDocumentTabId } from './tab-id';
import { ImagePreview } from '../viewers/ImagePreview';
import { OfficePreview } from '../viewers/OfficePreview';
import { DocumentSelection } from '../viewers/DocumentSelection';
import { useWorkspaceStore } from '../../../workspace/view';
import { parseRemoteNodeId } from '../../../workspace/contract';

const PdfReader = lazy(() =>
  import('../viewers/PdfReader').then((module) => ({ default: module.PdfReader })),
);
const DocxPreview = lazy(() =>
  import('../viewers/DocxPreview').then((module) => ({ default: module.DocxPreview })),
);
const SheetPreview = lazy(() =>
  import('../viewers/SheetPreview').then((module) => ({ default: module.SheetPreview })),
);
export function ViewerSurface({
  tabId,
  groupId,
  doc,
  onRefresh,
}: {
  tabId: TabId;
  groupId: string;
  doc: LoadedDocument;
  onRefresh: () => void;
}) {
  const host = useDocumentHost();
  const entryId = parseDocumentTabId(tabId)?.entryId ?? null;
  const entryPath = useWorkspaceStore(
    (state) => state.workspace.entries.find((entry) => entry.id === entryId)?.path ?? entryId,
  );
  const locked = useDocumentLocked(entryId);
  const scrollKey = `${tabId}:${groupId}`;
  const initialScroll = () => documentScrollOf(scrollKey);
  const onScroll = (top: number) => rememberDocumentScroll(scrollKey, top);
  const watchDisk = (element: HTMLElement | null) => {
    if (!element || !doc.watchesDisk) return;
    window.addEventListener('focus', onRefresh);
    return () => window.removeEventListener('focus', onRefresh);
  };

  const { content } = doc;
  const branch = content.format;
  const exported = content.office?.export;
  const bytes = content.bytes;
  const onOfficeRefresh = () => {
    onRefresh();
    host.onExported?.(tabId);
  };
  const toolbar = (controls?: ReactNode, find?: DocumentFind) => (
    <DocumentToolbarBar
      content={content}
      entryId={entryId}
      find={find}
      controls={controls}
      actions={entryId ? <DownloadFileButton entryId={entryId} /> : undefined}
    />
  );

  const viewerOwnsToolbar =
    ((branch === 'pdf' || branch === 'docx' || branch === 'xlsx' || branch === 'pptx') &&
      !!content.previewUrl) ||
    (branch === 'pptx' && !!exported?.previewUrl);

  const surface = (bottomInset = 0) => {
    return (
      <section
        ref={watchDisk}
        data-code-scroll-surface=""
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
        style={{ '--document-chat-inset': `${bottomInset}px` } as CSSProperties}
        aria-label={i18nT('document.document', { value0: content.title })}
      >
        {!viewerOwnsToolbar && toolbar()}
        {branch === 'pdf' &&
          (content.previewUrl ? (
            <Suspense
              fallback={
                <p className="p-4 text-ui-body text-ink-2">{i18nT('document.loading_reader')}</p>
              }
            >
              <PdfReader
                key={content.previewUrl}
                url={content.previewUrl}
                initialScroll={initialScroll}
                onScroll={onScroll}
                toolbar={toolbar}
              />
            </Suspense>
          ) : (
            <p className="p-4 text-ui-body text-ink-2">{i18nT('document.preparing_for_preview')}</p>
          ))}
        {branch === 'image' && bytes && (
          <ImagePreview
            key={tabId + ':' + (content.revision ?? '')}
            bytes={bytes}
            mime={content.mime}
            title={content.title}
          />
        )}
        {(branch === 'docx' || branch === 'xlsx' || branch === 'pptx') && (
          <OfficePreview url={content.previewUrl ?? ''} toolbar={toolbar}>
            {(branch === 'docx' || branch === 'xlsx') &&
              (content.previewUrl ? (
                <Suspense
                  fallback={
                    <p className="p-4 text-ui-body text-ink-2">
                      {i18nT('document.loading_preview')}
                    </p>
                  }
                >
                  {branch === 'docx' ? (
                    <DocxPreview
                      key={content.previewUrl}
                      url={content.previewUrl}
                      toolbar={toolbar}
                    />
                  ) : (
                    <SheetPreview
                      key={content.previewUrl}
                      url={content.previewUrl}
                      toolbar={toolbar}
                    />
                  )}
                </Suspense>
              ) : (
                <p className="p-4 text-ui-body text-ink-2">
                  {i18nT('document.preparing_for_preview')}
                </p>
              ))}
            {branch === 'pptx' && (
              <div className="flex min-h-0 flex-1 flex-col">
                {exported?.previewUrl ? (
                  <Suspense
                    fallback={
                      <p className="p-4 text-ui-body text-ink-2">
                        {i18nT('document.loading_reader')}
                      </p>
                    }
                  >
                    <PdfReader
                      key={exported.previewUrl}
                      url={exported.previewUrl}
                      initialScroll={initialScroll}
                      onScroll={onScroll}
                      toolbar={(controls) => (
                        <>
                          {toolbar(controls)}
                          <OfficeExportBanner
                            exported={exported}
                            officeRef={doc.officeRef}
                            onExported={onOfficeRefresh}
                          />
                        </>
                      )}
                    />
                  </Suspense>
                ) : (
                  <>
                    {content.previewUrl && toolbar()}
                    <OfficePromptCard
                      title={content.title}
                      officeRef={doc.officeRef}
                      onExported={onOfficeRefresh}
                    />
                  </>
                )}
              </div>
            )}
          </OfficePreview>
        )}
        {branch === 'binary' && (
          <p className="p-6 text-ui-body text-ink-2">{i18nT('document.this_file_is_not')}</p>
        )}
      </section>
    );
  };

  const Chat = host.Chat;
  const selectable = ['docx', 'pptx', 'xlsx', 'pdf'].includes(branch);
  return Chat && entryId && (!locked || selectable) ? (
    <Chat entryId={entryId} groupId={groupId}>
      {(quote, bottomInset) =>
        selectable ? (
          <DocumentSelection
            key={content.previewUrl ?? tabId}
            title={content.title}
            path={parseRemoteNodeId(entryPath ?? '')?.path ?? entryPath ?? entryId}
            onQuote={quote}
            bottomInset={bottomInset}
            readOnlySource={locked}
          >
            {surface(bottomInset)}
          </DocumentSelection>
        ) : (
          surface(bottomInset)
        )
      }
    </Chat>
  ) : (
    surface()
  );
}
