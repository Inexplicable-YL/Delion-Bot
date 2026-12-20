import { t as i18nT } from '../../../../core/protocol/i18n';
import {
  lazy,
  Suspense,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEventHandler,
  type ReactNode,
} from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowDownIcon,
  ArrowsUpDownIcon,
  ArrowUpIcon,
  ArrowUturnLeftIcon,
  ArrowUturnRightIcon,
  ChevronDownIcon,
  DocumentDuplicateIcon,
} from '@heroicons/react/24/outline';
import { redo, undo } from '@codemirror/commands';
import { goToNextChunk, goToPreviousChunk } from '@codemirror/merge';
import type { EditorView } from '@codemirror/view';
import { createTwoFilesPatch } from 'diff';
import type { TabId } from '../../../../core/protocol/workbench';
import { Button } from '../../../../ui/Button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '../../../../ui/DropdownMenu';
import {
  DocumentToolbar,
  DocumentToolbarButton,
  DocumentToolbarDivider,
  type DocumentMode,
} from '../../../../ui/DocumentToolbar';
import { Resizer } from '../../../../ui/Resizer';
import { Spinner } from '../../../../ui/Spinner';
import { showToast } from '../../../../ui/Toast';
import {
  CodeScrollbar,
  DocumentEditor,
  documentFind,
  findKeyOf,
  ImagePreview,
  ReloadDraftButton,
  useDocumentDrafts,
  useDocumentImageResolver,
  useFindStore,
  useDocumentChangeRequest,
  useMarkdownPreviewHistory,
} from '../../../document/view';
import {
  isChatStoragePath,
  storageJoin,
  useWorkspaceStore,
  workspaceClient,
} from '../../../workspace/view';
import type { FileChangeDetail } from '../../../../core/protocol/agent';
import { formatByName, imageMimeOf, isTextContent } from '../../../../core/protocol/files';
import { agentClient, reviewClient } from '../client';
import { Centered } from '../Centered';
import { projectChangesQuery } from '../queries';
import { CommitReview } from '../timeline/CommitReview';
import { chatStoragePath } from './chat-storage-path';
import {
  isTimelineReview,
  parseReviewTabId,
  type ProjectTimelineReviewTarget,
  type SnapshotReviewTarget,
  type TimelineReviewTarget,
} from './tab-id';
import { basenameOf, STATUS_TEXT } from '../file-paths';
import { toggleAllContext } from '../diff/diff-gutter';
import { MergeDiff, type DiffEditorState } from '../diff/MergeDiff';
import type { ChangeDirection, synchronizeMarkdownScroll } from '../diff/markdown-scroll';
import { errorMessage } from '../../../../core/protocol/contract';

export function ReviewTab({ tabId, groupId }: { tabId: TabId; groupId: string }) {
  const target = parseReviewTabId(tabId);
  if (!target)
    return (
      <Shell>
        <Centered>{i18nT('review.invalid_review_tag')}</Centered>
      </Shell>
    );

  if (target.kind === 'commit') return <CommitReview {...target} />;
  if (target.kind === 'snapshot' || target.kind === 'project-snapshot')
    return <SnapshotFileReview groupId={groupId} tabId={tabId} target={target} />;

  const findKey = findKeyOf(groupId, tabId);
  if (target.kind === 'uncommitted')
    return (
      <UncommittedFileReview findKey={findKey} projectId={target.projectId} path={target.path} />
    );

  if (target.kind === 'turn')
    return (
      <TurnFileReview
        findKey={findKey}
        path={target.path}
        sessionId={target.sessionId}
        turnId={target.turnId}
      />
    );

  if (isTimelineReview(target)) return <TimelineFileReview findKey={findKey} target={target} />;
  return <ProjectFileReview findKey={findKey} target={target} />;
}

function TurnFileReview({
  sessionId,
  turnId,
  path,
  findKey,
}: {
  sessionId: string;
  turnId: string;
  path: string;
  findKey: string;
}) {
  const {
    data: detail,
    error,
    refetch,
  } = useQuery({
    queryKey: ['review', 'turn-file-change', sessionId, turnId, path],
    queryFn: () => agentClient['read-turn-file-change']({ sessionId, turnId, path }),
    staleTime: Infinity,
  });

  return (
    <FileReview
      currentFile={null}
      detail={detail}
      error={error}
      findKey={findKey}
      onRetry={() => void refetch()}
    />
  );
}

function TimelineFileReview({
  target,
  findKey,
}: {
  target: Exclude<TimelineReviewTarget, SnapshotReviewTarget>;
  findKey: string;
}) {
  const { path, sessionId } = target;
  const directory = useWorkspaceStore((state) => state.workspace.directory);
  const storagePath = chatStoragePath(directory, sessionId, path);
  const {
    data: detail,
    error,
    refetch,
  } = useQuery({
    queryKey: ['review', 'timeline-review', target],
    queryFn: () => {
      if (target.kind === 'comparison')
        return reviewClient.compareFileVersions({
          sessionId,
          path,
          eventId: target.fromEventId,
          toEventId: target.toEventId,
        });
      return reviewClient.readFileVersion({
        sessionId,
        path,
        fromEventId: target.fromEventId,
        toEventId: target.toEventId,
      });
    },
    staleTime: target.kind === 'comparison' && target.toEventId === null ? 0 : Infinity,
  });

  return (
    <FileReview
      currentFile={target.kind === 'comparison' && target.toEventId === null ? storagePath : null}
      entryId={storagePath ?? path}
      detail={detail}
      error={error}
      findKey={findKey}
      onRetry={() => void refetch()}
    />
  );
}

function SnapshotFileReview({
  target,
  tabId,
  groupId,
}: {
  target: SnapshotReviewTarget;
  tabId: TabId;
  groupId: string;
}) {
  const { path, eventId } = target;
  const sessionSnapshot = target.kind === 'snapshot';
  const directory = useWorkspaceStore((state) => state.workspace.directory);
  const query = useQuery({
    queryKey: ['review', sessionSnapshot ? 'timeline-review' : 'project-review', target],
    queryFn: () =>
      sessionSnapshot
        ? reviewClient.readFileSnapshot({ sessionId: target.sessionId, path, eventId })
        : reviewClient.readProjectFileSnapshot({ projectId: target.projectId, path, eventId }),
    staleTime: Infinity,
  });
  return (
    <SnapshotReview
      {...query}
      entryId={
        sessionSnapshot ? (chatStoragePath(directory, target.sessionId, path) ?? path) : path
      }
      eventId={eventId}
      groupId={groupId}
      path={path}
      root={sessionSnapshot}
      tabId={tabId}
    />
  );
}

function ProjectFileReview({
  target,
  findKey,
}: {
  target: Exclude<ProjectTimelineReviewTarget, SnapshotReviewTarget>;
  findKey: string;
}) {
  const {
    data: detail,
    error,
    refetch,
  } = useQuery({
    queryKey: ['review', 'project-review', target],
    queryFn: () => {
      const { projectId, path } = target;
      if (target.kind === 'commit-file')
        return reviewClient.readProjectCommitFile({
          projectId,
          base: target.base,
          hash: target.hash,
          path,
          ...(target.oldPath && { oldPath: target.oldPath }),
        });
      if (target.kind === 'project-comparison')
        return reviewClient.compareProjectFileVersions({
          projectId,
          path,
          from: target.from,
          to: target.to,
        });
      return reviewClient.readProjectFileVersion({
        projectId,
        path,
        fromEventId: target.fromEventId,
        toEventId: target.toEventId,
      });
    },
    staleTime: target.kind === 'project-comparison' && target.to === null ? 0 : Infinity,
  });
  return (
    <FileReview
      currentFile={target.kind === 'project-comparison' && target.to === null ? target.path : null}
      entryId={target.path}
      detail={detail}
      error={error}
      findKey={findKey}
      onRetry={() => void refetch()}
    />
  );
}

function SnapshotReview({
  data,
  error,
  refetch,
  entryId,
  eventId,
  path,
  root,
  tabId,
  groupId,
}: {
  data: { bytes: Uint8Array | null; exists: boolean } | undefined;
  error: Error | null;
  refetch: () => unknown;
  entryId: string;
  eventId: string;
  path: string;
  root: boolean;
  tabId: TabId;
  groupId: string;
}) {
  if (!data || error) return <LoadState error={error} onRetry={() => void refetch()} />;
  const { bytes, exists } = data;
  const mime = imageMimeOf(path);
  const name = basenameOf(path);
  if (bytes && !mime && isTextContent(bytes)) {
    const text = new TextDecoder().decode(bytes);
    return (
      <DocumentEditor
        key={eventId}
        tabId={tabId}
        groupId={groupId}
        entryId={entryId}
        draft={{
          content: {
            title: name,
            format: formatByName(name) === 'markdown' ? 'markdown' : 'text',
            text,
            readOnly: true,
          },
          text,
          saved: text,
          saving: false,
          error: null,
        }}
        error={null}
        downloadable={false}
        snapshot
      />
    );
  }
  let content: ReactNode;
  if (!bytes)
    content = (
      <Centered>
        {exists ? i18nT('review.file_contents_not_saved') : i18nT('review.file_deleted_in_this')}
      </Centered>
    );
  else if (mime) content = <ImagePreview key={eventId} bytes={bytes} mime={mime} title={name} />;
  else content = <Centered>{i18nT('review.this_file_format_cannot')}</Centered>;
  return (
    <Shell label={i18nT('review.historical_documents')}>
      <DocumentToolbar
        path={path
          .split(/[/\\]+/)
          .filter(Boolean)
          .slice(root ? 1 : 0)}
      />
      {content}
    </Shell>
  );
}

function UncommittedFileReview({
  projectId,
  path,
  findKey,
}: {
  projectId: string;
  path: string;
  findKey: string;
}) {
  const {
    data: detail,
    error,
    refetch,
  } = useQuery({
    queryKey: ['review', 'uncommitted-file', projectId, path],
    queryFn: () => reviewClient.readUncommittedFileChange({ projectId, path }),
  });
  const { data: cwd } = useQuery({
    ...projectChangesQuery(projectId),
    select: (summary) => summary.cwd,
  });
  return (
    <FileReview
      currentFile={cwd ? storageJoin(cwd, ...path.split('/')) : null}
      detail={detail}
      error={error}
      findKey={findKey}
      onRetry={() => void refetch()}
    />
  );
}

function LoadState({ error, onRetry }: { error: Error | null; onRetry: () => void }) {
  return (
    <Shell>
      {error ? (
        <Centered role="alert">
          <div className="min-w-0 text-left">
            <p className="break-words">{errorMessage(error)}</p>
            <Button variant="ghost" onClick={onRetry}>
              {i18nT('review.retry')}
            </Button>
          </div>
        </Centered>
      ) : (
        <Centered role="status">
          <Spinner className="mr-2" />
          {i18nT('review.opening')}
        </Centered>
      )}
    </Shell>
  );
}

type LoadFailure = { error: Error; retry?: () => void };

function FileReview({
  detail,
  error,
  onRetry,
  currentFile,
  findKey,
  entryId,
}: {
  detail: FileChangeDetail | undefined;
  error: Error | null;
  onRetry: () => void;
  currentFile: string | null;
  findKey: string;
  entryId?: string;
}) {
  if (!detail) return <LoadState error={error} onRetry={onRetry} />;
  const loadFailure = error ? { error, retry: onRetry } : undefined;
  if (currentFile && detail.after !== null)
    return (
      <CurrentFileReview
        key={currentFile}
        detail={detail}
        entryId={currentFile}
        findKey={findKey}
        loadFailure={loadFailure}
      />
    );

  return (
    <DiffReview
      detail={detail}
      entryId={entryId ?? currentFile ?? detail.path}
      findKey={findKey}
      loadFailure={loadFailure}
    />
  );
}

type EditableFile = {
  entryId: string;
  text: string;
  error: string | null;
  resolveImage?: (src: string) => string;
  onChange: (text: string, undoRedo?: true) => void;
  onSave: () => void;
  onReload?: () => void;
};

function CurrentFileReview({
  entryId,
  detail,
  findKey,
  loadFailure,
}: {
  entryId: string;
  detail: FileChangeDetail;
  findKey: string;
  loadFailure?: LoadFailure;
}) {
  const resolveImage = useDocumentImageResolver();
  const draft = useDocumentDrafts((state) => state.drafts[entryId]);
  const [loadError, setLoadError] = useState<Error | null>(null);
  const reloadDraft = () => {
    setLoadError(null);
    return useDocumentDrafts
      .getState()
      .acquire(entryId, true)
      .catch((cause: unknown) => setLoadError(new Error(errorMessage(cause))));
  };
  const [lease] = useState(() => (element: HTMLElement | null) => {
    if (!element) return;
    void useDocumentDrafts
      .getState()
      .acquire(entryId)
      .catch((cause: unknown) => setLoadError(new Error(errorMessage(cause))));
    const onFocus = () => {
      const current = useDocumentDrafts.getState().drafts[entryId];
      if (!current || (!current.saving && current.text === current.saved)) void reloadDraft();
    };
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      void useDocumentDrafts.getState().release(entryId);
    };
  });
  const { format, readOnly, truncated } = draft?.content ?? {};
  const file: EditableFile | undefined =
    draft && !loadFailure && (format === 'markdown' || format === 'text') && !readOnly && !truncated
      ? {
          entryId,
          text: draft.text,
          error: draft.error,
          resolveImage: resolveImage && ((src) => resolveImage(entryId, src)),
          onChange: (text, undoRedo) => useDocumentDrafts.getState().edit(entryId, text, undoRedo),
          onSave: () => void useDocumentDrafts.getState().save(entryId),
          onReload:
            !draft.saving && draft.text !== draft.saved ? () => void reloadDraft() : undefined,
        }
      : undefined;
  const draftFailure = loadError
    ? {
        error: loadError,
        retry:
          !draft || (!draft.saving && draft.text === draft.saved)
            ? () => void reloadDraft()
            : undefined,
      }
    : undefined;
  return (
    <div ref={lease} className="contents">
      <DiffReview
        detail={detail}
        entryId={entryId}
        file={file}
        findKey={findKey}
        loadFailure={draftFailure ?? loadFailure}
      />
    </div>
  );
}

const SPLIT_MIN_WIDTH = 900;
const MIN_PANE_RATIO = 0.25;
const diffLayouts = ['auto', 'unified', 'split'] as const;
type DiffLayout = (typeof diffLayouts)[number];
const diffLayoutLabels = {
  auto: 'review.auto',
  unified: 'review.inline',
  split: 'review.side_by_side',
};

const MarkdownDiff = lazy(() =>
  import('../diff/MarkdownDiff').then((module) => ({ default: module.MarkdownDiff })),
);

function DiffReview({
  detail,
  entryId,
  file,
  findKey,
  loadFailure,
}: {
  detail: FileChangeDetail;
  entryId: string;
  file?: EditableFile;
  findKey: string;
  loadFailure?: LoadFailure;
}) {
  const [layout, setLayout] = useState<DiffLayout>('auto');
  const [mode, setMode] = useState<DocumentMode>('live');
  const [width, setWidth] = useState(0);
  const [splitRatio, setSplitRatio] = useState(0.5);
  const [editorState, setEditorState] = useState<DiffEditorState | null>(null);
  const editor = useRef<EditorView | null>(null);
  const markdownRenderer = useRef<ReturnType<typeof synchronizeMarkdownScroll>>(null);
  const scrollbarsRef = useRef<HTMLDivElement | null>(null);
  const findSession = useFindStore((state) => state.sessions[findKey]);
  const findSearch = useFindStore((state) => state.search);
  const directory = useWorkspaceStore((state) => state.workspace.directory);

  const observeWidth = (element: HTMLDivElement | null) => {
    const viewport = element?.firstElementChild;
    if (!viewport) return;
    const update = () => setWidth(viewport.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(viewport);
    return () => observer.disconnect();
  };

  const after = file ? file.text : detail.after;
  const requestChange = useDocumentChangeRequest(entryId, after ?? detail.before ?? '');
  const previewHistory = useMarkdownPreviewHistory(after ?? '', file?.onChange, file?.onSave);
  const textDiff = detail.textDiff && (detail.before !== null || after !== null);
  const diffStyle = layout === 'auto' ? (width >= SPLIT_MIN_WIDTH ? 'split' : 'unified') : layout;
  const split = diffStyle === 'split' && detail.status === 'modified';
  const canPreview = Boolean(
    detail.patch &&
    textDiff &&
    /\.(?:md|markdown|mdown|mkd|mkdn|mdwn|mdtxt|mdtext|workbook)$/i.test(detail.path),
  );
  const preview = canPreview && mode === 'live';
  const previewPatch =
    preview && file
      ? createTwoFilesPatch(detail.path, detail.path, detail.before ?? '', after ?? '')
      : detail.patch;
  const find =
    textDiff && !preview
      ? documentFind(
          findKey,
          findSession,
          findSearch,
          (after ?? '').replace(/\r\n?/g, '\n'),
          editorState?.findTarget ?? null,
        )
      : undefined;
  const jumpToChange = (direction: ChangeDirection) => {
    if (preview) markdownRenderer.current?.jumpToChange(direction);
    else if (editor.current)
      (direction === 'next' ? goToNextChunk : goToPreviousChunk)(editor.current);
  };
  const runHistory = (command: typeof undo) => {
    const view = editor.current;
    if (!view) return;
    view.focus();
    command(view);
  };
  const copy = () =>
    void navigator.clipboard.writeText(after ?? '').catch((cause: unknown) =>
      showToast({
        variant: 'error',
        title: i18nT('review.copy_failed'),
        description: errorMessage(cause),
      }),
    );
  return (
    <Shell
      label={i18nT('review.change_review_2', {
        value0: i18nT(STATUS_TEXT[detail.status]),
        value1: detail.path,
      })}
      onKeyDown={preview ? previewHistory.onKeyDown : undefined}
    >
      <DocumentToolbar
        path={detail.path.split(/[/\\]+/).filter(Boolean)}
        mode={mode}
        onModeChange={
          canPreview
            ? (next) => {
                setMode(next);
              }
            : undefined
        }
        previewLabel={i18nT('review.preview_markdown_differences')}
        onOpenInFolder={
          file && !isChatStoragePath(directory, file.entryId)
            ? () =>
                void workspaceClient.openLocal(file.entryId).catch((cause: unknown) =>
                  showToast({
                    variant: 'error',
                    title: i18nT('review.failed_to_open_the'),
                    description: errorMessage(cause),
                  }),
                )
            : undefined
        }
        find={find?.toolbar}
        controls={
          textDiff && (
            <>
              <DocumentToolbarButton label={i18nT('review.copy_full_text')} onClick={copy}>
                <DocumentDuplicateIcon />
              </DocumentToolbarButton>
              {file && (
                <>
                  <DocumentToolbarDivider />
                  <DocumentToolbarButton
                    label={i18nT('review.cancel_2')}
                    disabled={preview ? !previewHistory.canUndo : !editorState?.canUndo}
                    onClick={() => (preview ? previewHistory.run('undo') : runHistory(undo))}
                  >
                    <ArrowUturnLeftIcon />
                  </DocumentToolbarButton>
                  <DocumentToolbarButton
                    label={i18nT('review.redo')}
                    disabled={preview ? !previewHistory.canRedo : !editorState?.canRedo}
                    onClick={() => (preview ? previewHistory.run('redo') : runHistory(redo))}
                  >
                    <ArrowUturnRightIcon />
                  </DocumentToolbarButton>
                </>
              )}
              <DocumentToolbarDivider />
              {!preview && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button aria-label={i18nT('review.diff_layout')} size="sm" variant="outline">
                      {i18nT(diffLayoutLabels[layout])}
                      <ChevronDownIcon className="size-3.5" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuRadioGroup value={layout}>
                      {diffLayouts.map((option) => (
                        <DropdownMenuRadioItem
                          className="py-1.5 pr-3 data-[state=checked]:bg-selected"
                          key={option}
                          onSelect={() => setLayout(option)}
                          value={option}
                        >
                          {i18nT(diffLayoutLabels[option])}
                        </DropdownMenuRadioItem>
                      ))}
                    </DropdownMenuRadioGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
              <DocumentToolbarButton
                label={i18nT('review.last_change')}
                onClick={() => jumpToChange('previous')}
              >
                <ArrowUpIcon />
              </DocumentToolbarButton>
              <DocumentToolbarButton
                label={i18nT('review.next_change')}
                onClick={() => jumpToChange('next')}
              >
                <ArrowDownIcon />
              </DocumentToolbarButton>
              {!preview && detail.before !== null && after !== null && (
                <DocumentToolbarButton
                  label={
                    editorState?.contextExpanded
                      ? i18nT('review.collapse_all_unmodified_code')
                      : i18nT('review.expand_all_unmodified_code')
                  }
                  aria-pressed={editorState?.contextExpanded ?? false}
                  onClick={() => {
                    if (editor.current) toggleAllContext(editor.current);
                  }}
                >
                  <ArrowsUpDownIcon />
                </DocumentToolbarButton>
              )}
            </>
          )
        }
      />
      {detail.note && (
        <p className="shrink-0 border-b px-4 py-2 text-ui-subhead text-ink-2">{detail.note}</p>
      )}
      {loadFailure && (
        <p
          role="alert"
          className="shrink-0 break-words border-b px-4 py-2 text-ui-subhead text-danger"
        >
          {errorMessage(loadFailure.error)}
          {loadFailure.retry && (
            <button className="ml-3 underline" onClick={loadFailure.retry}>
              {i18nT('review.retry')}
            </button>
          )}
        </p>
      )}
      {file?.error && (
        <div
          role="alert"
          className="shrink-0 break-words border-b px-4 py-2 text-ui-subhead text-danger"
        >
          {file.error}
          <button className="ml-3 underline" onClick={file.onSave}>
            {i18nT('review.retry_saving')}
          </button>
          {file.onReload && <ReloadDraftButton onReload={file.onReload} />}
        </div>
      )}
      {!preview && textDiff && (
        <div
          ref={scrollbarsRef}
          className="pointer-events-none absolute inset-x-0 bottom-0 z-sticky grid min-w-0"
          style={{
            width: width || undefined,
            gridTemplateColumns: split ? `${width * splitRatio}px minmax(0, 1fr)` : undefined,
          }}
        >
          {(split
            ? [i18nT('review.original_code'), i18nT('review.modified_code')]
            : [i18nT('review.code')]
          ).map((label, index) => (
            <CodeScrollbar
              key={index}
              label={i18nT('review.horizontal_scroll', { value0: label })}
              className="row-start-1"
              style={{ gridColumn: index + 1 }}
            />
          ))}
        </div>
      )}
      {textDiff ? (
        <div
          className="relative flex min-h-0 min-w-0 flex-1 flex-col"
          ref={observeWidth}
          style={{ '--review-split': `${splitRatio * 100}%` } as CSSProperties}
        >
          {preview ? (
            <div className="flex min-h-0 min-w-0 flex-1">
              <Suspense
                fallback={
                  <Centered role="status">
                    <Spinner />
                  </Centered>
                }
              >
                <MarkdownDiff
                  before={detail.before}
                  after={after}
                  patch={previewPatch!}
                  rendererRef={markdownRenderer}
                  onRequestChange={requestChange}
                  edit={
                    file && {
                      entryId: file.entryId,
                      resolveImage: file.resolveImage,
                      onChange: previewHistory.change,
                      editorRef: previewHistory.editor,
                    }
                  }
                />
              </Suspense>
            </div>
          ) : (
            <div className="min-h-0 min-w-0 flex-1 overflow-auto [overflow-anchor:none] [scrollbar-gutter:stable]">
              <MergeDiff
                key={`${split}:${Boolean(file)}`}
                path={detail.path}
                before={detail.before ?? ''}
                after={after ?? ''}
                split={split}
                editable={Boolean(file)}
                initialContextExpanded={editorState?.contextExpanded ?? false}
                find={find?.resolved ?? null}
                onChange={
                  file &&
                  ((text, undoRedo) => {
                    if (previewHistory.canUndo || previewHistory.canRedo) previewHistory.clear();
                    file.onChange(text, undoRedo);
                  })
                }
                onSave={file?.onSave}
                onState={setEditorState}
                editorRef={editor}
                scrollbarsRef={scrollbarsRef}
              />
            </div>
          )}
          {(preview || split) && width > 0 && (
            <div className="absolute inset-y-0 z-raised w-px" style={{ left: width * splitRatio }}>
              <Resizer
                label={i18nT('review.adjust_the_column_width')}
                value={width * splitRatio}
                min={width * MIN_PANE_RATIO}
                max={width * (1 - MIN_PANE_RATIO)}
                defaultValue={width / 2}
                onChange={(next) => setSplitRatio(next / width)}
                className="h-full w-full bg-line-strong"
              />
            </div>
          )}
        </div>
      ) : (
        <Centered>{i18nT('review.this_file_has_no')}</Centered>
      )}
    </Shell>
  );
}

function Shell({
  children,
  label = i18nT('review.change_review'),
  onKeyDown,
}: {
  children: ReactNode;
  label?: string;
  onKeyDown?: KeyboardEventHandler<HTMLElement>;
}) {
  return (
    <section
      aria-label={label}
      onKeyDown={onKeyDown}
      data-code-scroll-surface=""
      className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      {children}
    </section>
  );
}
