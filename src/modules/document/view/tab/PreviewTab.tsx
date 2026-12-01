import { lazy, Suspense, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';

import { Button } from '../../../../ui/Button';
import { Card } from '../../../../ui/Card';
import {
  DocumentToolbar,
  type DocumentFind,
  type DocumentMode,
} from '../../../../ui/DocumentToolbar';
import { useRootFontSize } from '../../../../ui/root-font-size';
import { sanitizeHtml, sanitizeHtmlWithAssets } from '../render/sanitize-html';
import { showToast } from '../../../../ui/Toast';
import { parseRemoteNodeId, type TabId } from '../../../workspace/contract';
import {
  DownloadFileButton,
  isChatStoragePath,
  useWorkspaceStore,
  workspaceClient,
  workspaceEntryPath,
} from '../../../workspace/view';
import { CodeViewer } from '../viewers/CodeViewer';
import { findKeyOf } from '../find/find';
import { useContentLoader, type LoadedDocument } from './Loader';
import { OfficeExportBanner, OfficePromptCard } from '../viewers/OfficePrompt';
import {
  documentScrollOf,
  rememberDocumentMode,
  rememberDocumentScroll,
  useDocumentView,
} from './view-state';
import { parseDocumentTabId } from './tab-id';
import { Spinner } from '../../../../ui/Spinner';
import { errorMessage } from '../../../../core/protocol/contract';
import { ImagePreview } from '../viewers/ImagePreview';

const PdfReader = lazy(() =>
  import('../viewers/PdfReader').then((module) => ({ default: module.PdfReader })),
);
const DocxPreview = lazy(() =>
  import('../viewers/DocxPreview').then((module) => ({ default: module.DocxPreview })),
);
const SheetPreview = lazy(() =>
  import('../viewers/SheetPreview').then((module) => ({ default: module.SheetPreview })),
);
export type PreviewBranch =
  'source' | 'html' | 'pdf' | 'image' | 'docx' | 'xlsx' | 'pptx' | 'text' | 'binary';

function previewBranchOf(doc: LoadedDocument): PreviewBranch {
  if (doc.source) return 'source';
  const { format } = doc.content;
  if (
    format === 'html' ||
    format === 'pdf' ||
    format === 'image' ||
    format === 'docx' ||
    format === 'xlsx' ||
    format === 'pptx' ||
    format === 'binary'
  )
    return format;
  return 'text';
}

export function PreviewTab({ tabId, groupId }: { tabId: TabId; groupId: string }) {
  const loader = useContentLoader();
  const rootSize = useRootFontSize();
  const target = parseDocumentTabId(tabId);
  const entryId = target && 'entryId' in target ? target.entryId : null;
  const entries = useWorkspaceStore((state) => state.workspace.entries);
  const directory = useWorkspaceStore((state) => state.workspace.directory);
  const htmlMode = useDocumentView((state) => state.modes[tabId] ?? 'live');
  const query = useQuery({
    queryKey: ['preview', tabId, rootSize],
    queryFn: async () => {
      const doc = await loader.loadDocument(tabId);
      if (doc.content.format !== 'html' || doc.source) return { doc, html: '' };
      const readAsset = loader.readHtmlAsset;
      const html =
        target && 'entryId' in target && readAsset
          ? await sanitizeHtmlWithAssets(doc.content.text, rootSize, (path) =>
              readAsset(target.entryId, path),
            )
          : sanitizeHtml(doc.content.text, '', rootSize, 'auto');
      return { doc, html };
    },
    enabled: target !== null,
    gcTime: 0,
  });
  const doc = query.data?.doc;
  const error = query.isError && !doc && !query.isFetching ? errorMessage(query.error) : null;
  const scrollKey = `${tabId}:${groupId}`;
  const initialScroll = () => documentScrollOf(scrollKey);
  const onScroll = (top: number) => rememberDocumentScroll(scrollKey, top);
  const sourceScrollKey = `${scrollKey}:source`;

  const load = () =>
    void query.refetch().then((result) => {
      if (result.isError && result.data)
        showToast({
          variant: 'error',
          title: '重新读取文件失败',
          description: errorMessage(result.error),
        });
    });

  const watchesDisk = doc?.watchesDisk === true;
  const watchDisk = (element: HTMLElement | null) => {
    if (!element || !watchesDisk) return;
    const onFocus = () => load();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  };

  const content = doc?.content;
  if (!target)
    return (
      <div className="flex min-h-0 min-w-0 flex-1 items-center justify-center p-6 text-ui-body text-ink-2">
        无效的文档标签：{tabId}
      </div>
    );
  if (!doc || !content)
    return (
      <div className="flex min-h-0 min-w-0 flex-1 items-center justify-center p-6 text-ui-body text-ink-2">
        {error ? (
          <div role="alert" className="min-w-0">
            <p className="break-words">{error}</p>
            <Button variant="ghost" onClick={() => load()}>
              重试
            </Button>
          </div>
        ) : (
          <>
            <Spinner className="mr-2" />
            正在打开…
          </>
        )}
      </div>
    );

  const branch = previewBranchOf(doc);
  const path = entryId ? workspaceEntryPath(entries, entryId) : [];
  const openInFolder =
    entryId && !parseRemoteNodeId(entryId) && !isChatStoragePath(directory, entryId)
      ? () => {
          if (window.delionBot)
            void workspaceClient.openLocal(entryId).catch((cause) =>
              showToast({
                variant: 'error',
                title: '打开所在文件夹失败',
                description: errorMessage(cause),
              }),
            );
        }
      : undefined;
  const SourceDocument = doc.source?.document;
  const exported = content.office?.export;
  const bytes = content.bytes;
  const openLink = (url: string) => loader.openLink(url);
  const onOfficeRefresh = () => {
    load();
    loader.onExported?.(tabId);
  };
  const toolbar = (controls?: ReactNode, find?: DocumentFind) => (
    <DocumentToolbar
      find={find}
      path={path.length ? path : [content.title]}
      {...(branch === 'html' && {
        mode: htmlMode,
        onModeChange: (mode: DocumentMode) => rememberDocumentMode(tabId, mode),
        previewLabel: '返回安全预览',
      })}
      onOpenInFolder={openInFolder}
      onReload={load}
      controls={controls}
      actions={entryId ? <DownloadFileButton entryId={entryId} /> : undefined}
    />
  );
  const codeSource = branch === 'text' || (branch === 'html' && htmlMode === 'source');
  const viewerOwnsToolbar =
    codeSource ||
    ((branch === 'pdf' || branch === 'docx' || branch === 'xlsx') && !!content.previewUrl) ||
    (branch === 'pptx' && !!exported?.previewUrl);
  const findKey = findKeyOf(groupId, tabId);
  const truncatedNotice = (
    <p className="shrink-0 border-b px-4 py-2 text-ui-subhead text-ink-2">
      文件超过 1 MB，这里只显示开头部分。
    </p>
  );

  return (
    <section
      ref={watchDisk}
      data-code-scroll-surface=""
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      aria-label={`文档：${content.title}`}
    >
      {SourceDocument && (
        <SourceDocument
          content={content}
          navigate={loader.navigate}
          onReload={load}
          sourceId={doc.source!.id}
        />
      )}
      {branch !== 'source' && !viewerOwnsToolbar && toolbar()}
      {branch === 'html' && htmlMode === 'source' && (
        <CodeViewer
          value={content.text ?? ''}
          filename={content.title}
          initialScroll={() => documentScrollOf(sourceScrollKey)}
          onScroll={(top) => rememberDocumentScroll(sourceScrollKey, top)}
          findKey={findKey}
          toolbar={(find) => toolbar(undefined, find)}
        />
      )}
      {branch === 'html' && htmlMode === 'live' && (
        <Card className="min-h-0 flex-1">
          <iframe
            title={content.title}
            className="size-full border-0 bg-paper"
            sandbox="allow-same-origin"
            referrerPolicy="no-referrer"
            srcDoc={query.data?.html}
            onLoad={(event) => {
              const frame = event.currentTarget;
              const frameDoc = frame.contentDocument;
              if (!frameDoc) return;
              frame.contentWindow?.scrollTo(0, initialScroll());
              frameDoc.addEventListener('click', (e) => {
                const target = (e.target as Element).closest?.('a[data-preview-href]');
                const href = target?.getAttribute('data-preview-href');
                if (href) {
                  e.preventDefault();
                  openLink(href);
                }
              });
              frame.contentWindow?.addEventListener('scroll', () =>
                onScroll(frame.contentWindow?.scrollY ?? 0),
              );
            }}
          />
        </Card>
      )}
      {branch === 'pdf' &&
        (content.previewUrl ? (
          <Suspense fallback={<p className="p-4 text-ui-body text-ink-2">正在加载阅读器…</p>}>
            <PdfReader
              key={content.previewUrl}
              url={content.previewUrl}
              initialScroll={initialScroll}
              onScroll={onScroll}
              toolbar={toolbar}
            />
          </Suspense>
        ) : (
          <p className="p-4 text-ui-body text-ink-2">正在准备预览…</p>
        ))}
      {branch === 'image' && bytes && (
        <ImagePreview
          key={tabId + ':' + (content.revision ?? '')}
          bytes={bytes}
          mime={content.mime}
          title={content.title}
        />
      )}
      {(branch === 'docx' || branch === 'xlsx') &&
        (content.previewUrl ? (
          <Suspense fallback={<p className="p-4 text-ui-body text-ink-2">正在加载预览…</p>}>
            {branch === 'docx' ? (
              <DocxPreview key={content.previewUrl} url={content.previewUrl} toolbar={toolbar} />
            ) : (
              <SheetPreview key={content.previewUrl} url={content.previewUrl} toolbar={toolbar} />
            )}
          </Suspense>
        ) : (
          <p className="p-4 text-ui-body text-ink-2">正在准备预览…</p>
        ))}
      {branch === 'pptx' && (
        <div className="flex min-h-0 flex-1 flex-col">
          {exported?.previewUrl ? (
            <Suspense fallback={<p className="p-4 text-ui-body text-ink-2">正在加载阅读器…</p>}>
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
            <OfficePromptCard
              title={content.title}
              officeRef={doc.officeRef}
              onExported={onOfficeRefresh}
            />
          )}
        </div>
      )}
      {branch === 'binary' && (
        <p className="p-6 text-ui-body text-ink-2">
          这个文件不是 UTF-8 文本或体积过大，无法内嵌预览，请下载文件或用默认程序打开。
        </p>
      )}
      {content.truncated && branch === 'html' && truncatedNotice}
      {branch === 'text' && (
        <CodeViewer
          value={content.text ?? ''}
          filename={content.title}
          initialScroll={initialScroll}
          onScroll={onScroll}
          findKey={findKey}
          toolbar={(find) => (
            <>
              {toolbar(undefined, find)}
              {content.truncated && truncatedNotice}
            </>
          )}
        />
      )}
    </section>
  );
}
