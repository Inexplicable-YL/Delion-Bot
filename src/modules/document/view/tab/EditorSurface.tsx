import { t as i18nT } from '../../../../core/protocol/i18n';
import { Suspense, useState, type CSSProperties, type ReactNode } from 'react';
import {
  ArrowUturnLeftIcon,
  ArrowUturnRightIcon,
  DocumentDuplicateIcon,
} from '@heroicons/react/24/outline';

import { Button } from '../../../../ui/Button';
import { showToast } from '../../../../ui/Toast';
import type { TabId } from '../../../../core/protocol/workbench';
import { parseRemoteNodeId, type DocumentContent } from '../../../workspace/contract';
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
import {
  useDocumentLocked,
  useDocumentHost,
  useDocumentChangeRequest,
  type DocumentDraft,
  type QuoteDocumentSelection,
} from './DocumentHost';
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
import { HtmlPreview } from '../viewers/HtmlPreview';
import { ImagePreview } from '../viewers/ImagePreview';

const imageInsert = (entryId: string) =>
  markdownImageInsert((file) => saveMarkdownImage(entryId, file), markdownImageError);

export function EditorSurface({
  tabId,
  groupId,
  initialContent,
}: {
  tabId: TabId;
  groupId: string;
  initialContent?: DocumentContent;
}) {
  const target = parseDocumentTabId(tabId);
  const entryId = target && 'entryId' in target ? target.entryId : null;
  const host = useDocumentHost();
  const locked = useDocumentLocked(entryId);
  const draft = useDocumentDrafts((state) =>
    entryId === null ? undefined : state.drafts[entryId],
  );
  const [failure, setFailure] = useState<{ entryId: string; message: string } | null>(null);
  const error = failure && failure.entryId === entryId ? failure.message : null;
  const reload = (id: string) => {
    setFailure(null);
    void host
      .acquire(id, true)
      .catch((cause: unknown) => setFailure({ entryId: id, message: errorMessage(cause) }));
  };
  const [attachDraft] = useState(() => (element: HTMLElement | null) => {
    if (!element || entryId === null) return;
    void host
      .acquire(entryId, false, initialContent)
      .catch((cause: unknown) => setFailure({ entryId, message: errorMessage(cause) }));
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
        {i18nT('document.invalid_document_tag')}
        {tabId}
      </section>
    );

  const editor = (onQuote?: QuoteDocumentSelection, bottomInset?: number) =>
    draft && (
      <DocumentEditor
        tabId={tabId}
        groupId={groupId}
        entryId={entryId}
        draft={draft}
        error={error}
        onRetry={() => reload(entryId)}
        onQuote={onQuote}
        bottomInset={bottomInset}
        downloadable
      />
    );

  const Chat = host.Chat;
  return (
    <div ref={attachDraft} className="contents">
      {draft ? (
        Chat && !locked ? (
          <Chat entryId={entryId} groupId={groupId}>
            {editor}
          </Chat>
        ) : (
          editor()
        )
      ) : (
        <section className="flex min-h-0 min-w-0 flex-1 items-center justify-center p-6 text-ui-body text-ink-2">
          {error ? (
            <div role="alert" className="min-w-0">
              <p className="break-words">{error}</p>
              <Button variant="ghost" onClick={() => reload(entryId)}>
                {i18nT('document.retry')}
              </Button>
            </div>
          ) : (
            <>
              <Spinner className="mr-2" />
              {i18nT('document.opening')}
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
  onQuote,
  bottomInset = 0,
}: {
  tabId: TabId;
  groupId: string;
  entryId: string;
  draft: DocumentDraft;
  error: string | null;
  onRetry?: () => void;
  downloadable: boolean;
  snapshot?: boolean;
  onQuote?: QuoteDocumentSelection;
  bottomInset?: number;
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
  const requestChange = useDocumentChangeRequest(entryId, draft.text, onQuote);
  const resolveImage = (src: string) => (snapshot ? src : host.resolveImage(entryId, src));

  if (draft.content.text === undefined)
    return (
      <section className="flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-ui-body text-ink-2">
        <p>
          “{draft.content.title}
          {i18nT('document.is_not_utf_8')}
        </p>
        <Button
          variant="secondary"
          onClick={() =>
            void workspaceClient.openFile(entryId).catch((cause: unknown) =>
              showToast({
                variant: 'error',
                title: i18nT('document.open_failed'),
                description: errorMessage(cause),
              }),
            )
          }
        >
          {i18nT('document.open_with_default_program')}
        </Button>
      </section>
    );

  const markdown = draft.content.format === 'markdown';
  const html = draft.content.format === 'html';
  const svg = draft.content.format === 'image';
  const hasPreview = markdown || html || svg;
  const canInsertImage = markdown && !readOnly && !parseRemoteNodeId(entryId);
  const retryRead = () => {
    setSelection(null);
    previewHistory.clear();
    onRetry?.();
  };

  const mode = savedMode ?? (hasPreview && draft.text.trim() ? 'live' : 'source');
  const preview = hasPreview && mode === 'live';
  const previewScrollKey = `${scrollKey}:preview`;
  const changePreview = (next: string) => {
    if (savedMode === undefined) rememberDocumentMode(modeKey, 'live');
    previewHistory.change(next);
  };
  const liveFind =
    markdown && preview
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
        label={i18nT('document.copy_full_text')}
        onClick={() =>
          void navigator.clipboard.writeText(draft.text).catch((cause: unknown) =>
            showToast({
              variant: 'error',
              title: i18nT('document.copy_failed'),
              description: errorMessage(cause),
            }),
          )
        }
      >
        <DocumentDuplicateIcon />
      </DocumentToolbarButton>
      {!readOnly && (
        <>
          <DocumentToolbarDivider />
          <DocumentToolbarButton
            label={i18nT('document.cancel_2')}
            disabled={!previewHistory.canUndo}
            onClick={() => previewHistory.run('undo')}
          >
            <ArrowUturnLeftIcon />
          </DocumentToolbarButton>
          <DocumentToolbarButton
            label={i18nT('document.redo')}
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
          hasPreview
            ? (next) => {
                setSelection(null);
                rememberDocumentMode(modeKey, next);
              }
            : undefined
        }
        previewLabel={
          markdown
            ? i18nT('document.preview_markdown')
            : html
              ? i18nT('document.return_to_safety_preview')
              : i18nT('document.preview_picture')
        }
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
              {i18nT('document.retry')}
            </button>
          )}
          {draft.error && (
            <>
              <button className="ml-3 underline" onClick={() => void host.save(entryId)}>
                {i18nT('document.retry_saving')}
              </button>
              {onRetry && !draft.saving && draft.text !== draft.saved && (
                <ReloadDraftButton onReload={retryRead} />
              )}
              {host.saveAsNewNote && (
                <button
                  className="ml-3 underline"
                  onClick={() => host.saveAsNewNote?.(entryId, draft.text)}
                >
                  {i18nT('document.save_as_new_note')}
                </button>
              )}
            </>
          )}
        </div>
      )}
      {draft.content.truncated && (
        <p className="shrink-0 border-b px-4 py-2 text-ui-subhead text-ink-2">
          {i18nT('document.the_file_exceeds_1')}
        </p>
      )}
    </>
  );

  return (
    <section
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      style={{ '--document-chat-inset': `${bottomInset}px` } as CSSProperties}
      aria-label={i18nT('document.file', { value0: draft.content.title })}
      onKeyDown={markdown && preview ? previewHistory.onKeyDown : undefined}
    >
      {preview ? (
        <>
          {toolbar(markdown ? previewControls : undefined, liveFind?.toolbar)}
          {html ? (
            <HtmlPreview
              entryId={entryId}
              title={draft.content.title}
              text={draft.text}
              bottomInset={bottomInset}
              initialScroll={() => documentScrollOf(previewScrollKey)}
              onScroll={(top) => rememberDocumentScroll(previewScrollKey, top)}
            />
          ) : svg ? (
            <ImagePreview
              key={draft.content.truncated ? draft.content.revision : draft.text}
              bytes={draft.content.bytes ?? new TextEncoder().encode(draft.text)}
              mime={draft.content.mime}
              title={draft.content.title}
            />
          ) : (
            <Suspense
              fallback={
                <div role="status" className="grid flex-1 place-items-center">
                  <Spinner />
                </div>
              }
            >
              <MarkdownPreview
                text={draft.text}
                paneProps={{ style: { paddingBlockEnd: 'var(--document-chat-inset)' } }}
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
                entryId={canInsertImage ? entryId : undefined}
                onRequestChange={requestChange}
              />
            </Suspense>
          )}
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
          extensions={canInsertImage ? [imageInsert(entryId)] : []}
          onRequestChange={readOnly && !snapshot ? undefined : requestChange}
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
