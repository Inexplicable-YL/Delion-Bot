import { lazy, Suspense, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowDownIcon,
  ArrowsUpDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
} from '@heroicons/react/24/outline';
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
  type DocumentMode,
} from '../../../../ui/DocumentToolbar';
import { Resizer } from '../../../../ui/Resizer';
import { Spinner } from '../../../../ui/Spinner';
import { CodeScrollbar, CodeViewer, ImagePreview } from '../../../document/view';
import type { FileChangeDetail } from '../../../../core/protocol/agent';
import { imageMimeOf, isTextContent } from '../../../../core/protocol/files';
import { agentClient, reviewClient } from '../client';
import { Centered } from '../Centered';
import { CommitReview } from '../timeline/CommitReview';
import {
  isTimelineReview,
  parseReviewTabId,
  type ProjectTimelineReviewTarget,
  type TimelineReviewTarget,
} from './tab-id';
import { basenameOf, STATUS_TEXT } from '../file-paths';
import { DiffScroller, PatchDiffView } from '../diff/PierreDiff';
import type { ChangeDirection, ReviewDiffRenderer } from '../diff/review-diff-renderer';
import type { synchronizeMarkdownScroll } from '../diff/markdown-scroll';
import { errorMessage } from '../../../../core/protocol/contract';

export function ReviewTab({ tabId }: { tabId: TabId; groupId: string }) {
  const target = parseReviewTabId(tabId);
  if (target?.kind === 'uncommitted')
    return <UncommittedFileReview projectId={target.projectId} path={target.path} />;
  if (target?.kind === 'turn')
    return (
      <TurnFileReview path={target.path} sessionId={target.sessionId} turnId={target.turnId} />
    );
  if (target?.kind === 'snapshot') return <SnapshotFileReview target={target} />;
  if (isTimelineReview(target)) return <TimelineFileReview target={target} />;
  if (target?.kind === 'project-snapshot') return <ProjectSnapshotReview target={target} />;
  if (target?.kind === 'commit')
    return <CommitReview hash={target.hash} projectId={target.projectId} />;
  if (target) return <ProjectFileReview target={target} />;
  return (
    <Shell>
      <Centered>无效的审阅标签</Centered>
    </Shell>
  );
}

function TurnFileReview({
  sessionId,
  turnId,
  path,
}: {
  sessionId: string;
  turnId: string;
  path: string;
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

  return <FileReview detail={detail} error={error} onReload={() => void refetch()} />;
}

function TimelineFileReview({
  target,
}: {
  target: Exclude<TimelineReviewTarget, { kind: 'snapshot' }>;
}) {
  const { path, sessionId } = target;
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

  return <FileReview detail={detail} error={error} onReload={() => void refetch()} />;
}

function SnapshotFileReview({
  target,
}: {
  target: Extract<TimelineReviewTarget, { kind: 'snapshot' }>;
}) {
  const { sessionId, path, eventId } = target;
  const query = useQuery({
    queryKey: ['review', 'timeline-review', target],
    queryFn: () => reviewClient.readFileSnapshot({ sessionId, path, eventId }),
    staleTime: Infinity,
  });
  return <SnapshotReview {...query} eventId={eventId} path={path} root />;
}

function ProjectFileReview({
  target,
}: {
  target: Exclude<ProjectTimelineReviewTarget, { kind: 'project-snapshot' }>;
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
  return <FileReview detail={detail} error={error} onReload={() => void refetch()} />;
}

function ProjectSnapshotReview({
  target,
}: {
  target: Extract<ProjectTimelineReviewTarget, { kind: 'project-snapshot' }>;
}) {
  const { projectId, path, eventId } = target;
  const query = useQuery({
    queryKey: ['review', 'project-review', target],
    queryFn: () => reviewClient.readProjectFileSnapshot({ projectId, path, eventId }),
    staleTime: Infinity,
  });
  return <SnapshotReview {...query} eventId={eventId} path={path} root={false} />;
}

function SnapshotReview({
  data,
  error,
  refetch,
  eventId,
  path,
  root,
}: {
  data: { bytes: Uint8Array | null; exists: boolean } | undefined;
  error: Error | null;
  refetch: () => unknown;
  eventId: string;
  path: string;
  root: boolean;
}) {
  if (!data || error)
    return <FileReview detail={undefined} error={error} onReload={() => void refetch()} />;
  const { bytes, exists } = data;
  const mime = imageMimeOf(path);
  const name = basenameOf(path);
  let content: ReactNode;
  if (!bytes)
    content = <Centered>{exists ? '此版本未保存文件内容' : '此版本中文件已删除'}</Centered>;
  else if (mime) content = <ImagePreview key={eventId} bytes={bytes} mime={mime} title={name} />;
  else if (isTextContent(bytes))
    content = (
      <CodeViewer
        key={eventId}
        filename={name}
        value={new TextDecoder().decode(bytes)}
        initialScroll={() => 0}
        onScroll={() => {}}
      />
    );
  else content = <Centered>此文件格式无法预览</Centered>;
  return (
    <Shell label="历史文件">
      <DocumentToolbar
        path={path
          .split(/[/\\]+/)
          .filter(Boolean)
          .slice(root ? 1 : 0)}
        onReload={() => void refetch()}
      />
      {content}
    </Shell>
  );
}

function UncommittedFileReview({ projectId, path }: { projectId: string; path: string }) {
  const {
    data: detail,
    error,
    refetch,
  } = useQuery({
    queryKey: ['review', 'uncommitted-file', projectId, path],
    queryFn: () => reviewClient.readUncommittedFileChange({ projectId, path }),
    gcTime: 0,
  });
  return <FileReview detail={detail} error={error} onReload={() => void refetch()} />;
}

const SPLIT_MIN_WIDTH = 900;
const MIN_PANE_RATIO = 0.25;
const diffLayouts = ['auto', 'unified', 'split'] as const;
const diffLayoutLabels = { auto: '自动', unified: '内联', split: '并排' } as const;
type DiffLayout = (typeof diffLayouts)[number];

const MarkdownDiff = lazy(() =>
  import('../diff/MarkdownDiff').then((module) => ({ default: module.MarkdownDiff })),
);

function FileReview({
  detail,
  error,
  onReload,
}: {
  detail: FileChangeDetail | undefined;
  error: Error | null;
  onReload: () => void;
}) {
  const [layout, setLayout] = useState<DiffLayout>('auto');
  const [mode, setMode] = useState<DocumentMode>('live');
  const [expandedPatch, setExpandedPatch] = useState<string | null>(null);
  const [width, setWidth] = useState(0);
  const [splitRatio, setSplitRatio] = useState(0.5);
  const renderer = useRef<ReviewDiffRenderer | null>(null);
  const markdownRenderer = useRef<ReturnType<typeof synchronizeMarkdownScroll>>(null);
  const scrollbarsRef = useRef<HTMLDivElement | null>(null);

  const observeWidth = (element: HTMLDivElement | null) => {
    const viewport = element?.firstElementChild;
    if (!viewport) return;
    const update = () => setWidth(viewport.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(viewport);
    return () => observer.disconnect();
  };

  if (error)
    return (
      <Shell>
        <Centered role="alert">
          <div className="min-w-0 text-left">
            <p className="break-words">{errorMessage(error)}</p>
            <Button variant="ghost" onClick={onReload}>
              重试
            </Button>
          </div>
        </Centered>
      </Shell>
    );
  if (!detail)
    return (
      <Shell>
        <Centered role="status">
          <Spinner className="mr-2" />
          正在打开…
        </Centered>
      </Shell>
    );

  const oldFile = detail.before !== null ? { name: detail.path, contents: detail.before } : null;
  const newFile = detail.after !== null ? { name: detail.path, contents: detail.after } : null;
  const diffStyle = layout === 'auto' ? (width >= SPLIT_MIN_WIDTH ? 'split' : 'unified') : layout;
  const split = diffStyle === 'split' && detail.status === 'modified';
  const expandUnchanged = detail.patch !== null && expandedPatch === detail.patch;
  const canPreview = Boolean(
    detail.patch &&
    detail.textDiff &&
    (oldFile || newFile) &&
    /\.(?:md|markdown|mdown|mkd|mkdn|mdwn|mdtxt|mdtext|workbook)$/i.test(detail.path),
  );
  const preview = canPreview && mode === 'live';
  const jumpToChange = (direction: ChangeDirection) =>
    (preview ? markdownRenderer.current : renderer.current)?.jumpToChange(direction);
  const onContextExpansionChange = (expanded: boolean) =>
    setExpandedPatch(expanded ? detail.patch : null);
  return (
    <Shell label={`改动审阅：${STATUS_TEXT[detail.status]} ${detail.path}`}>
      <DocumentToolbar
        path={detail.path.split(/[/\\]+/).filter(Boolean)}
        onReload={onReload}
        mode={mode}
        onModeChange={
          canPreview
            ? (next) => {
                setMode(next);
                setExpandedPatch(null);
              }
            : undefined
        }
        previewLabel="预览 Markdown 差异"
        controls={
          detail.patch && (
            <>
              {!preview && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button aria-label="差异布局" size="sm" variant="ghost">
                      {diffLayoutLabels[layout]}
                      <ChevronDownIcon className="size-3.5" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="min-w-28">
                    <DropdownMenuRadioGroup value={layout}>
                      {diffLayouts.map((option) => (
                        <DropdownMenuRadioItem
                          key={option}
                          onSelect={() => setLayout(option)}
                          value={option}
                        >
                          {diffLayoutLabels[option]}
                        </DropdownMenuRadioItem>
                      ))}
                    </DropdownMenuRadioGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
              <DocumentToolbarButton label="上一个改动" onClick={() => jumpToChange('previous')}>
                <ArrowUpIcon />
              </DocumentToolbarButton>
              <DocumentToolbarButton label="下一个改动" onClick={() => jumpToChange('next')}>
                <ArrowDownIcon />
              </DocumentToolbarButton>
              {!preview && oldFile && newFile && (
                <DocumentToolbarButton
                  label={expandUnchanged ? '收起所有未修改的代码' : '展开所有未修改的代码'}
                  aria-pressed={expandUnchanged}
                  onClick={() => {
                    if (renderer.current)
                      onContextExpansionChange(renderer.current.toggleAllContext());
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
      {!preview && detail.patch && (
        <div
          ref={scrollbarsRef}
          className="pointer-events-none absolute inset-x-0 bottom-0 z-sticky grid min-w-0"
          style={{
            width: width || undefined,
            gridTemplateColumns: split ? `${width * splitRatio}px minmax(0, 1fr)` : undefined,
          }}
        >
          {(split ? ['原始代码', '修改后的代码'] : ['代码']).map((label, index) => (
            <CodeScrollbar
              key={index}
              label={`横向滚动${label}`}
              className="row-start-1"
              style={{ gridColumn: index + 1 }}
            />
          ))}
        </div>
      )}
      {detail.patch ? (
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
                  after={detail.after}
                  patch={detail.patch}
                  rendererRef={markdownRenderer}
                />
              </Suspense>
            </div>
          ) : (
            <DiffScroller>
              <PatchDiffView
                key={detail.patch}
                diffStyle={diffStyle}
                newFile={newFile}
                oldFile={oldFile}
                onContextExpansionChange={onContextExpansionChange}
                patch={detail.patch}
                rendererRef={renderer}
                scrollbarsRef={scrollbarsRef}
              />
            </DiffScroller>
          )}
          {(preview || split) && width > 0 && (
            <div className="absolute inset-y-0 z-raised w-px" style={{ left: width * splitRatio }}>
              <Resizer
                label="调整差异视图分栏宽度"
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
        <Centered>此文件没有可展示的文本差异</Centered>
      )}
    </Shell>
  );
}

function Shell({ children, label = '改动审阅' }: { children: ReactNode; label?: string }) {
  return (
    <section
      aria-label={label}
      data-code-scroll-surface=""
      className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      {children}
    </section>
  );
}
