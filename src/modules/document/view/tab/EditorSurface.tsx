import { Suspense, useState, type ReactNode } from 'react';
import {
  ArrowUturnLeftIcon,
  ArrowUturnRightIcon,
  DocumentDuplicateIcon,
} from '@heroicons/react/24/outline';

import { Button } from '../../../../ui/Button';
import { showToast } from '../../../../ui/Toast';
import type { TabId } from '../../../../core/protocol/workbench';
import { workspaceClient } from '../../../workspace/view';
import { DownloadFileButton } from './DownloadFileButton';
import {
  DocumentToolbarButton,
  DocumentToolbarDivider,
  type DocumentFind,
} from '../../../../ui/DocumentToolbar';
import { documentFind } from '../find/FindBubble';
import { findKeyOf, useFindStore } from '../find/find';
import { MarkdownPreview, type MarkdownPreviewSelection } from '../render/MarkdownPreview';
import { useDocumentHost, useMarkdownChangeRequest, type DocumentDraft } from './DocumentHost';
import { DocumentToolbarBar } from './DocumentToolbarBar';
import { parseDocumentTabId } from './tab-id';
import { ReloadDraftButton } from './ReloadDraftButton';
import { MarkdownEditor } from '../edit/MarkdownEditor';
import { useMarkdownPreviewHistory } from '../edit/preview-history';
import { ExportMenu } from '../export/ExportMenu';
import {
  documentScrollOf,
  rememberDocumentMode,
  rememberDocumentScroll,
  useDocumentView,
} from './view-state';
import { useDocumentDrafts } from '../edit/drafts';
import {
  markdownImageError,
  markdownImageInsert,
  saveMarkdownImage,
} from '../edit/markdown-image-insert';
import { Spinner } from '../../../../ui/Spinner';
import { errorMessage } from '../../../../core/protocol/contract';

const imageInsert = (entryId: string) =>
  markdownImageInsert((file) => saveMarkdownImage(entryId, file), markdownImageError);

export function EditorSurface({ tabId, groupId }: { tabId: TabId; groupId: string }) {
  const target = parseDocumentTabId(tabId);
  const entryId = target && 'entryId' in target ? target.entryId : null;
  const host = useDocumentHost();
  const draft = useDocumentDrafts((state) =>
    entryId === null ? undefined : state.drafts[entryId],
  );
  const [failure, setFailure] = useState<{ entryId: string; message: string } | null>(null);
  const error = failure && failure.entryId === entryId ? failure.message : null;
  const reload = (id: string) => {
    setFailure(null);
    void host
      .acquire(id, true)
      .catch((cause) => setFailure({ entryId: id, message: errorMessage(cause) }));
  };
  const [attachDraft] = useState(() => (element: HTMLElement | null) => {
    if (!element || entryId === null) return;
    void host
      .acquire(entryId)
      .catch((cause) => setFailure({ entryId, message: errorMessage(cause) }));
    const onFocus = () => {
      const current = useDocumentDrafts.getState().drafts[entryId];
      if (!current || (!current.saving && current.text === current.saved)) reload(entryId);
    };
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      void host.release(entryId);
    };
  });

  if (entryId === null)
    return (
      <section className="flex min-h-0 min-w-0 flex-1 items-center justify-center p-6 text-ui-body text-ink-2">
        无效的文档标签：{tabId}
      </section>
    );
  return (
    <div ref={attachDraft} className="contents">
      {draft ? (
        <DocumentEditor
          tabId={tabId}
          groupId={groupId}
          entryId={entryId}
          draft={draft}
          error={error}
          onRetry={() => reload(entryId)}
          downloadable
        />
      ) : (
        <section className="flex min-h-0 min-w-0 flex-1 items-center justify-center p-6 text-ui-body text-ink-2">
          {error ? (
            <div role="alert" className="min-w-0">
              <p className="break-words">{error}</p>
              <Button variant="ghost" onClick={() => reload(entryId)}>
                重试
              </Button>
            </div>
          ) : (
            <>
              <Spinner className="mr-2" />
              正在打开…
            </>
          )}
        </section>
      )}
    </div>
  );
}

export function DocumentEditor({
  tabId,
  groupId,
  entryId,
  draft,
  error,
  onRetry,
  downloadable,
  snapshot = false,
}: {
  tabId: TabId;
  groupId: string;
  entryId: string;
  draft: DocumentDraft;
  error: string | null;
  onRetry?: () => void;
  downloadable: boolean;
  snapshot?: boolean;
}) {
  const scrollKey = `${tabId}:${groupId}`;
  const host = useDocumentHost();
  const [selection, setSelection] = useState<MarkdownPreviewSelection | null>(null);
  const readOnly = draft.content.readOnly === true;
  const save = () => void host.save(entryId);
  const previewHistory = useMarkdownPreviewHistory(
    draft.text,
    readOnly ? undefined : (text, undoRedo) => host.edit(entryId, text, undoRedo),
    save,
  );
  const modeKey = snapshot ? tabId : entryId;
  const savedMode = useDocumentView((state) => state.modes[modeKey]);
  const findKey = findKeyOf(groupId, tabId);
  const findSession = useFindStore((state) => state.sessions[findKey]);
  const findSearch = useFindStore((state) => state.search);
  const requestChange = useMarkdownChangeRequest(entryId, draft.text);
  const resolveImage = (src: string) => (snapshot ? src : host.resolveImage(entryId, src));

  if (draft.content.format !== 'markdown' && draft.content.format !== 'text')
    return (
      <section className="flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-ui-body text-ink-2">
        <p>“{draft.content.title}”不是 UTF-8 文本，或超过 50 MB，无法在应用内打开。</p>
        <Button
          variant="secondary"
          onClick={() =>
            void workspaceClient.openFile(entryId).catch((cause) =>
              showToast({
                variant: 'error',
                title: '打开失败',
                description: errorMessage(cause),
              }),
            )
          }
        >
          用默认程序打开
        </Button>
      </section>
    );
  const markdown = draft.content.format === 'markdown';
  const retryRead = () => {
    setSelection(null);
    previewHistory.clear();
    onRetry?.();
  };

  const mode = savedMode ?? (markdown && draft.text.trim() ? 'live' : 'source');
  const preview = markdown && mode === 'live';
  const previewScrollKey = `${scrollKey}:preview`;
  const changePreview = (next: string) => {
    if (savedMode === undefined) rememberDocumentMode(modeKey, 'live');
    previewHistory.change(next);
  };
  const liveFind = preview
    ? documentFind(findKey, findSession, findSearch, draft.text, {
        selection: () =>
          selection ? { from: selection.start, to: selection.end } : { from: 0, to: 0 },
        replace: readOnly
          ? undefined
          : (changes) =>
              changePreview(
                changes
                  .map(
                    (change, index) =>
                      draft.text.slice(changes[index - 1]?.to ?? 0, change.from) + change.insert,
                  )
                  .join('') + draft.text.slice(changes.at(-1)!.to),
              ),
      })
    : undefined;
  const liveMatch = liveFind?.resolved?.matches[liveFind.resolved.current];
  const previewControls = (
    <>
      <DocumentToolbarButton
        label="复制全文"
        onClick={() =>
          void navigator.clipboard
            .writeText(draft.text)
            .catch((cause) =>
              showToast({ variant: 'error', title: '复制失败', description: errorMessage(cause) }),
            )
        }
      >
        <DocumentDuplicateIcon />
      </DocumentToolbarButton>
      {!readOnly && (
        <>
          <DocumentToolbarDivider />
          <DocumentToolbarButton
            label="撤销"
            disabled={!previewHistory.canUndo}
            onClick={() => previewHistory.run('undo')}
          >
            <ArrowUturnLeftIcon />
          </DocumentToolbarButton>
          <DocumentToolbarButton
            label="重做"
            disabled={!previewHistory.canRedo}
            onClick={() => previewHistory.run('redo')}
          >
            <ArrowUturnRightIcon />
          </DocumentToolbarButton>
        </>
      )}
    </>
  );
  const toolbar = (controls?: ReactNode, find?: DocumentFind) => (
    <>
      <DocumentToolbarBar
        content={draft.content}
        entryId={entryId}
        find={find}
        controls={markdown || !readOnly ? controls : undefined}
        mode={mode}
        onModeChange={
          markdown
            ? (next) => {
                setSelection(null);
                rememberDocumentMode(modeKey, next);
              }
            : undefined
        }
        previewLabel="预览 Markdown"
        actions={
          markdown ? (
            <ExportMenu
              filename={draft.content.title}
              text={draft.text}
              resolveImage={resolveImage}
            />
          ) : (
            downloadable && <DownloadFileButton entryId={entryId} />
          )
        }
      />
      {(error || draft.error) && (
        <div
          role="alert"
          className="shrink-0 break-words border-b px-4 py-2 text-ui-subhead text-danger"
        >
          {error ?? draft.error}
          {error && (
            <button className="ml-3 underline" onClick={retryRead}>
              重试
            </button>
          )}
          {draft.error && (
            <>
              <button className="ml-3 underline" onClick={() => void host.save(entryId)}>
                重试保存
              </button>
              {onRetry && !draft.saving && draft.text !== draft.saved && (
                <ReloadDraftButton onReload={retryRead} />
              )}
              {host.saveAsNewNote && (
                <button
                  className="ml-3 underline"
                  onClick={() => host.saveAsNewNote?.(entryId, draft.text)}
                >
                  另存为新笔记
                </button>
              )}
            </>
          )}
        </div>
      )}
      {draft.content.truncated && (
        <p className="shrink-0 border-b px-4 py-2 text-ui-subhead text-ink-2">
          文件超过 1 MB，这里只读显示开头部分。要编辑完整内容请用外部编辑器打开。
        </p>
      )}
    </>
  );

  return (
    <section
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      aria-label={`文件：${draft.content.title}`}
      onKeyDown={preview ? previewHistory.onKeyDown : undefined}
    >
      {preview ? (
        <>
          {toolbar(previewControls, liveFind?.toolbar)}
          <Suspense
            fallback={
              <div role="status" className="grid flex-1 place-items-center">
                <Spinner />
              </div>
            }
          >
            <MarkdownPreview
              text={draft.text}
              resolveImage={resolveImage}
              initialScroll={() => documentScrollOf(previewScrollKey)}
              onScroll={(top) => rememberDocumentScroll(previewScrollKey, top)}
              findMatch={
                liveMatch && {
                  start: liveMatch.from,
                  end: liveMatch.to,
                  reveal: liveFind!.resolved!.reveal,
                }
              }
              onChange={readOnly ? undefined : changePreview}
              onSelection={setSelection}
              editorRef={previewHistory.editor}
              entryId={entryId}
              onRequestChange={requestChange}
            />
          </Suspense>
        </>
      ) : (
        <MarkdownEditor
          toolbar={toolbar}
          key={markdown ? mode : 'code'}
          value={draft.text}
          filename={draft.content.title}
          editorStateKey={`${tabId}:${groupId}:${markdown ? mode : 'code'}`}
          findKey={findKey}
          initialScroll={() => documentScrollOf(scrollKey)}
          readOnly={readOnly}
          extensions={markdown && !readOnly ? [imageInsert(entryId)] : []}
          onChange={(...change) => {
            if (markdown && savedMode === undefined) rememberDocumentMode(modeKey, 'source');
            if (previewHistory.canUndo || previewHistory.canRedo) previewHistory.clear();
            host.edit(entryId, ...change);
          }}
          onSave={() => {
            if (!readOnly) void host.save(entryId);
          }}
          onScroll={(top) => rememberDocumentScroll(scrollKey, top)}
        />
      )}
    </section>
  );
}
