import { Suspense, useRef, useState, type ReactNode } from 'react';
import { EditorState, type TransactionSpec } from '@codemirror/state';
import { markdown as markdownSupport, markdownLanguage } from '@codemirror/lang-markdown';
import {
  ArrowUturnLeftIcon,
  ArrowUturnRightIcon,
  DocumentDuplicateIcon,
} from '@heroicons/react/24/outline';

import { Button } from '../../../../ui/Button';
import { showToast } from '../../../../ui/Toast';
import { parseRemoteNodeId, type TabId } from '../../../workspace/contract';
import { useChatDrafts } from '../../../chat/view';
import {
  chatStorageSessionId,
  DownloadFileButton,
  isChatStoragePath,
  useWorkspaceStore,
  workspaceClient,
  workspaceEntryPath,
} from '../../../workspace/view';
import {
  DocumentToolbar,
  DocumentToolbarButton,
  DocumentToolbarDivider,
  type DocumentFind,
} from '../../../../ui/DocumentToolbar';
import { documentFind } from '../find/FindBubble';
import { findKeyOf, useFindStore } from '../find/find';
import {
  MarkdownPreview,
  type MarkdownPreviewEditor,
  type MarkdownPreviewSelection,
} from '../render/MarkdownPreview';
import { useNoteDraftSource } from '../edit/DraftSource';
import { lineSeparatorOf, MarkdownEditor, replaceDocument } from '../edit/MarkdownEditor';
import { selectionFormat, type MarkdownFormatEditor } from '../edit/markdown-format';
import { SelectionToolbar } from '../edit/SelectionToolbar';
import { ExportMenu } from '../export/ExportMenu';
import {
  noteScrollOf,
  rememberNoteMode,
  rememberNoteScroll,
  useNoteViewMemory,
} from './view-memory';
import { useNoteDrafts } from '../edit/drafts';
import { markdownImageInsert, markdownImageReference } from '../edit/markdown-image-insert';
import { Spinner } from '../../../../ui/Spinner';
import { ConfirmDialog } from '../../../../ui/Dialog';
import { errorMessage } from '../../../../core/protocol/contract';

const saveImage = async (entryId: string, file: File) => {
  if (!window.delionBot) throw new Error('仅桌面应用支持插入本地图片');
  return workspaceClient.saveNoteImage({
    id: entryId,
    name: file.name,
    bytes: new Uint8Array(await file.arrayBuffer()),
  });
};

const imageError = (cause: unknown) =>
  showToast({ variant: 'error', title: '插入图片失败', description: errorMessage(cause) });

const imageInsert = (entryId: string) =>
  markdownImageInsert((file) => saveImage(entryId, file), imageError);

type PreviewEdit = { start: number; before: string; after: string };
const emptyPreviewHistory = { undo: [] as PreviewEdit[], redo: [] as PreviewEdit[] };

export function parseNoteTabId(tabId: string): string | null {
  if (!tabId.startsWith('note:')) return null;
  const entryId = tabId.slice('note:'.length);
  return entryId || null;
}

export function NoteTab({ tabId, groupId }: { tabId: TabId; groupId: string }) {
  const entryId = parseNoteTabId(tabId);
  const scrollKey = `${tabId}:${groupId}`;
  const source = useNoteDraftSource();
  const draft = useNoteDrafts((state) => (entryId === null ? undefined : state.drafts[entryId]));
  const entries = useWorkspaceStore((state) => state.workspace.entries);
  const directory = useWorkspaceStore((state) => state.workspace.directory);
  const [failure, setFailure] = useState<{ entryId: string; message: string } | null>(null);
  const error = failure && failure.entryId === entryId ? failure.message : null;
  const [confirmReload, setConfirmReload] = useState(false);
  const [selection, setSelection] = useState<MarkdownPreviewSelection | null>(null);
  const previewEditor = useRef<MarkdownPreviewEditor | null>(null);
  const formatToolbar = useRef<HTMLDivElement | null>(null);
  const [previewHistory, setPreviewHistory] = useState(emptyPreviewHistory);
  const savedMode = useNoteViewMemory((state) => state.modes[entryId ?? '']);
  const findKey = findKeyOf(groupId, tabId);
  const findSession = useFindStore((state) => state.sessions[findKey]);
  const findSearch = useFindStore((state) => state.search);
  const reload = (id: string) => {
    setFailure(null);
    void source
      .acquire(id, true)
      .catch((cause) => setFailure({ entryId: id, message: errorMessage(cause) }));
  };
  const [attachDraft] = useState(() => (element: HTMLElement | null) => {
    if (!element || entryId === null) return;
    void source
      .acquire(entryId)
      .catch((cause) => setFailure({ entryId, message: errorMessage(cause) }));
    const onFocus = () => {
      const current = useNoteDrafts.getState().drafts[entryId];
      if (!current || (!current.saving && current.text === current.saved)) reload(entryId);
    };
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      void source.release(entryId);
    };
  });

  if (entryId === null)
    return (
      <section
        ref={attachDraft}
        className="flex min-h-0 min-w-0 flex-1 items-center justify-center p-6 text-ui-body text-ink-2"
      >
        无效的笔记标签：{tabId}
      </section>
    );
  if (!draft)
    return (
      <section
        ref={attachDraft}
        className="flex min-h-0 min-w-0 flex-1 items-center justify-center p-6 text-ui-body text-ink-2"
      >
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
    );

  if (draft.content.format !== 'markdown' && draft.content.format !== 'text')
    return (
      <section
        ref={attachDraft}
        className="flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-ui-body text-ink-2"
      >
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
  const path = workspaceEntryPath(entries, entryId);
  const markdown = draft.content.format === 'markdown';
  const readOnly = draft.content.readOnly === true;
  const dirty = draft.text !== draft.saved;
  const runReload = () => {
    setSelection(null);
    setPreviewHistory(emptyPreviewHistory);
    reload(entryId);
  };
  const openInFolder = () => {
    if (window.delionBot)
      void workspaceClient.openLocal(entryId).catch((cause) =>
        showToast({
          variant: 'error',
          title: '打开所在文件夹失败',
          description: errorMessage(cause),
        }),
      );
  };

  const mode = savedMode ?? (markdown && draft.text.trim() ? 'live' : 'source');
  const preview = markdown && mode === 'live';
  const previewScrollKey = `${scrollKey}:preview`;
  const recordPreviewEdit = (start: number, before: string, after: string) => {
    if (before !== after)
      setPreviewHistory((history) => ({
        undo: [...history.undo, { start, before, after }],
        redo: [],
      }));
  };
  const applyPreviewHistory = (action: 'undo' | 'redo') => {
    const edit = previewHistory[action].at(-1);
    if (!edit) return;
    const from = action === 'undo' ? edit.after : edit.before;
    const to = action === 'undo' ? edit.before : edit.after;
    if (draft.text.slice(edit.start, edit.start + from.length) !== from) {
      setPreviewHistory(emptyPreviewHistory);
      return;
    }
    const next = draft.text.slice(0, edit.start) + to + draft.text.slice(edit.start + from.length);
    const position = edit.start + to.length;
    if (previewEditor.current)
      previewEditor.current.commit(next, { start: position, end: position }, (value) =>
        source.edit(entryId, value, true),
      );
    else source.edit(entryId, next, true);
    setPreviewHistory(
      action === 'undo'
        ? { undo: previewHistory.undo.slice(0, -1), redo: [...previewHistory.redo, edit] }
        : { redo: previewHistory.redo.slice(0, -1), undo: [...previewHistory.undo, edit] },
    );
  };
  const changePreview = (next: string) => {
    if (savedMode === undefined) rememberNoteMode(entryId, 'live');
    const { from, to, insert } = replaceDocument(draft.text, next);
    recordPreviewEdit(from, draft.text.slice(from, to), insert);
    source.edit(entryId, next);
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
  const formatState =
    selection &&
    EditorState.create({
      doc: draft.text,
      extensions: [
        markdownSupport({ base: markdownLanguage }),
        EditorState.lineSeparator.of(lineSeparatorOf(draft.text)),
      ],
      selection: {
        anchor: draft.text.slice(0, selection.start).replace(/\r\n/g, '\n').length,
        head: draft.text.slice(0, selection.end).replace(/\r\n/g, '\n').length,
      },
    });
  const runFormat = (command?: (editor: MarkdownFormatEditor) => void) => {
    if (!selection || !formatState) return;
    if (!command) {
      previewEditor.current?.commit(draft.text, selection);
      return;
    }
    command({
      state: formatState,
      dispatch: (spec: TransactionSpec) => {
        const transaction = formatState.update(spec);
        if (!transaction.docChanged) return;
        const { from, to } = formatState.selection.main;
        const start = transaction.state.sliceDoc(0, transaction.changes.mapPos(from, 1)).length;
        const end = transaction.state.sliceDoc(0, transaction.changes.mapPos(to, -1)).length;
        previewEditor.current?.commit(transaction.state.sliceDoc(), {
          start,
          end: Math.max(start, end),
        });
      },
    });
  };
  const requestSessionId = parseRemoteNodeId(entryId)
    ? null
    : chatStorageSessionId(directory, entryId);
  const selectedSource = selection ? draft.text.slice(selection.start, selection.end) : '';
  const requestQuote = selectedSource.trim();
  const requestChange = () => {
    if (!selection || !requestSessionId) return;
    const from = selection.start + selectedSource.length - selectedSource.trimStart().length;
    const lineOf = (offset: number) => draft.text.slice(0, offset).split('\n').length;
    const { drafts, update } = useChatDrafts.getState();
    update(requestSessionId, {
      comments: [
        ...(drafts[requestSessionId]?.comments ?? []),
        {
          quote: requestQuote,
          comment: '',
          file: {
            path: entryId,
            startLine: lineOf(from),
            endLine: lineOf(from + requestQuote.length),
          },
        },
      ],
    });
    setSelection(null);
  };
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
      <DocumentToolbarDivider />
      <DocumentToolbarButton
        label="撤销"
        disabled={readOnly || !previewHistory.undo.length}
        onClick={() => applyPreviewHistory('undo')}
      >
        <ArrowUturnLeftIcon />
      </DocumentToolbarButton>
      <DocumentToolbarButton
        label="重做"
        disabled={readOnly || !previewHistory.redo.length}
        onClick={() => applyPreviewHistory('redo')}
      >
        <ArrowUturnRightIcon />
      </DocumentToolbarButton>
    </>
  );
  const toolbar = (controls?: ReactNode, find?: DocumentFind) => (
    <>
      <DocumentToolbar
        find={find}
        controls={markdown || !readOnly ? controls : undefined}
        path={path.length ? path : [draft.content.title]}
        mode={mode}
        onModeChange={
          markdown
            ? (next) => {
                setSelection(null);
                rememberNoteMode(entryId, next);
              }
            : undefined
        }
        previewLabel="预览 Markdown"
        onOpenInFolder={
          parseRemoteNodeId(entryId) || isChatStoragePath(directory, entryId)
            ? undefined
            : openInFolder
        }
        actions={
          markdown ? (
            <ExportMenu
              filename={draft.content.title}
              text={draft.text}
              resolveImage={(src) => source.resolveImage(entryId, src)}
            />
          ) : (
            <DownloadFileButton entryId={entryId} />
          )
        }
        onReload={() => {
          if (dirty) setConfirmReload(true);
          else runReload();
        }}
      />
      {(error || draft.error) && (
        <div
          role="alert"
          className="shrink-0 break-words border-b px-4 py-2 text-ui-subhead text-danger"
        >
          {error ?? draft.error}
          {error && (
            <button className="ml-3 underline" onClick={runReload}>
              重试
            </button>
          )}
          {draft.error && (
            <>
              <button className="ml-3 underline" onClick={() => void source.save(entryId)}>
                重试保存
              </button>
              {source.saveAsNewNote && (
                <button
                  className="ml-3 underline"
                  onClick={() => source.saveAsNewNote?.(entryId, draft.text)}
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
      ref={attachDraft}
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      aria-label={`文件：${draft.content.title}`}
      onKeyDown={(event) => {
        if (!preview || readOnly || !(event.metaKey || event.ctrlKey)) return;
        if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)
          return;
        if (event.key.toLowerCase() === 'z' || event.key.toLowerCase() === 'y') {
          event.preventDefault();
          applyPreviewHistory(event.shiftKey || event.key.toLowerCase() === 'y' ? 'redo' : 'undo');
        } else if (event.key.toLowerCase() === 's') {
          event.preventDefault();
          void source.save(entryId);
        }
      }}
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
              resolveImage={(src) => source.resolveImage(entryId, src)}
              initialScroll={() => noteScrollOf(previewScrollKey)}
              onScroll={(top) => rememberNoteScroll(previewScrollKey, top)}
              findMatch={
                liveMatch && {
                  start: liveMatch.from,
                  end: liveMatch.to,
                  reveal: liveFind!.resolved!.reveal,
                }
              }
              onChange={readOnly ? undefined : changePreview}
              onSelection={
                readOnly
                  ? undefined
                  : (next) => {
                      if (next || !formatToolbar.current?.hasAttribute('data-link-editing'))
                        setSelection(next);
                    }
              }
              editorRef={previewEditor}
              onInsertImages={
                readOnly
                  ? undefined
                  : async (files) => {
                      const references = [];
                      for (const file of files) {
                        try {
                          references.push(
                            markdownImageReference(file.name, await saveImage(entryId, file)),
                          );
                        } catch (error) {
                          imageError(error);
                        }
                      }
                      return references.join('\n');
                    }
              }
              onToggleTask={
                readOnly
                  ? undefined
                  : (marker, checked) => {
                      const previous = draft.text[marker]!;
                      const next = checked ? 'x' : ' ';
                      recordPreviewEdit(marker, previous, next);
                      source.edit(
                        entryId,
                        draft.text.slice(0, marker) + next + draft.text.slice(marker + 1),
                      );
                    }
              }
            />
            {selection && formatState && !readOnly && (
              <SelectionToolbar
                toolbarRef={formatToolbar}
                anchor={{
                  current: { getBoundingClientRect: () => selection.range.getBoundingClientRect() },
                }}
                format={selectionFormat(formatState)}
                visible
                run={runFormat}
                onRequestChange={requestSessionId && requestQuote ? requestChange : undefined}
              />
            )}
          </Suspense>
        </>
      ) : (
        <MarkdownEditor
          toolbar={toolbar}
          key={markdown ? mode : 'code'}
          value={draft.text}
          filename={draft.content.title}
          editorStateKey={`document:${entryId}:${groupId}:${markdown ? mode : 'code'}`}
          findKey={findKey}
          initialScroll={() => noteScrollOf(scrollKey)}
          readOnly={readOnly}
          extensions={markdown && !readOnly ? [imageInsert(entryId)] : []}
          onChange={(...change) => {
            if (markdown && savedMode === undefined) rememberNoteMode(entryId, 'source');
            if (previewHistory.undo.length || previewHistory.redo.length)
              setPreviewHistory(emptyPreviewHistory);
            source.edit(entryId, ...change);
          }}
          onSave={() => void source.save(entryId)}
          onScroll={(top) => rememberNoteScroll(scrollKey, top)}
        />
      )}
      <ConfirmDialog
        confirmLabel="重新载入"
        description="重新载入会抛弃当前未保存的草稿，是否继续？"
        destructive
        onConfirm={() => {
          setConfirmReload(false);
          runReload();
        }}
        onOpenChange={setConfirmReload}
        open={confirmReload}
        title="重新载入"
      />
    </section>
  );
}
