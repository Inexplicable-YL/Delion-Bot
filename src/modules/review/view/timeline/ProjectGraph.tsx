import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowPathIcon,
  ChevronDownIcon,
  CloudIcon,
  ShareIcon,
  ViewfinderCircleIcon,
} from '@heroicons/react/24/outline';
import { errorMessage } from '../../../../core/protocol/contract';
import type { TabId } from '../../../../core/protocol/workbench';
import { cn } from '../../../../ui/cn';
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '../../../../ui/ContextMenu';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '../../../../ui/DropdownMenu';
import { IconButton } from '../../../../ui/IconButton';
import { PROJECT_TIMELINE_PAGE_SIZE, projectGraphQuery } from '../queries';
import { parseReviewTabId, reviewTabId } from '../tab/tab-id';
import { CommitHoverCard, CommitMenuItems } from './CommitHoverCard';
import { layoutCommits } from './commit-graph';
import { TimelineSection } from './TimelineSection';

const colors = ['text-accent-ink', 'text-warning', 'text-success', 'text-ink-2'];
const tone = (index: number) => colors[index % colors.length];
const x = (column: number) => column * 16 + 8;

function GraphNode({
  row,
  columns,
  current,
}: {
  row: ReturnType<typeof layoutCommits>[number];
  columns: number;
  current: boolean;
}) {
  const cx = x(row.column);
  const merge = row.outgoing.length > 1;
  return (
    <svg
      aria-hidden
      className={cn('h-control-xs max-w-1/3 shrink-0 touch:h-control-lg', tone(row.color))}
      fill="none"
      preserveAspectRatio="none"
      stroke="currentColor"
      strokeWidth="1.5"
      style={{ width: `calc(var(--spacing-icon-sm) * ${columns})` }}
      viewBox={`0 0 ${columns * 16} 28`}
    >
      {row.through.map(({ from, to, color }) => (
        <path
          className={tone(color)}
          d={`M${x(from)} 0 C${x(from)} 16 ${x(to)} 12 ${x(to)} 28`}
          key={from}
        />
      ))}
      {row.connected && <path d={`M${cx} 0 V14`} />}
      {row.outgoing.map(({ to, color }) => (
        <path className={tone(color)} d={`M${cx} 14 C${cx} 22 ${x(to)} 20 ${x(to)} 28`} key={to} />
      ))}
      <circle
        className={current || merge ? 'fill-canvas' : 'fill-current'}
        cx={cx}
        cy="14"
        r={current || merge ? 5 : 3}
        strokeWidth="2"
      />
      {merge && <circle cx={cx} cy="14" fill="currentColor" r="2" stroke="none" />}
    </svg>
  );
}

export function ProjectGraph({
  projectId,
  branch,
  activeTab,
  onOpen,
  onRefresh,
}: {
  projectId: string;
  branch: string | null | undefined;
  activeTab: TabId | null;
  onOpen: (tabId: TabId) => void;
  onRefresh: () => void;
}) {
  const [open, setOpen] = useState(true);
  const [allBranches, setAllBranches] = useState(false);
  const [limit, setLimit] = useState(PROJECT_TIMELINE_PAGE_SIZE);
  const head = useRef<HTMLButtonElement>(null);
  const graph = useQuery(projectGraphQuery(projectId, allBranches, limit, open));
  const commits = graph.data?.commits ?? [];
  const rows = layoutCommits(commits);
  const columns = Math.max(1, ...rows.map((row) => row.width));
  const target = activeTab && parseReviewTabId(activeTab);
  const selected =
    target &&
    (target.kind === 'commit' || target.kind === 'commit-file') &&
    target.projectId === projectId
      ? target.hash
      : null;
  let message: string | null = null;
  if (graph.error) message = errorMessage(graph.error);
  else if (!graph.data) message = '正在读取提交记录…';
  else if (!commits.length) message = '没有提交记录';

  return (
    <TimelineSection
      title="图表"
      subtitle={null}
      message={message}
      open={open}
      onToggle={() => setOpen(!open)}
      actions={
        <>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                aria-label={allBranches ? '筛选分支，全部分支' : '筛选分支，当前分支'}
                className="flex min-h-control-xs shrink-0 items-center gap-1 rounded-control px-1 text-ui-subhead text-ink-2 hover:bg-hover hover:text-ink touch:min-h-control-lg"
                title={allBranches ? '全部分支' : '当前分支'}
                type="button"
              >
                <ShareIcon aria-hidden className="size-4 -rotate-90" />
                {allBranches ? '全部' : '当前'}
                <ChevronDownIcon aria-hidden className="size-3 @max-3xs:hidden" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuRadioGroup
                value={allBranches ? 'all' : 'current'}
                onValueChange={(value) => {
                  setAllBranches(value === 'all');
                  setLimit(PROJECT_TIMELINE_PAGE_SIZE);
                }}
              >
                <DropdownMenuRadioItem value="current">当前分支</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="all">全部分支</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <IconButton
            aria-label="定位当前提交"
            className="@max-3xs:hidden"
            disabled={!commits.some((commit) => commit.current)}
            onClick={() => head.current?.scrollIntoView({ block: 'center' })}
            size="xs"
            title="定位当前提交"
          >
            <ViewfinderCircleIcon />
          </IconButton>
          <IconButton
            aria-label="刷新图表"
            disabled={graph.isFetching}
            onClick={onRefresh}
            size="xs"
            title="刷新图表"
          >
            <ArrowPathIcon />
          </IconButton>
        </>
      }
    >
      <ul aria-label="Git 提交历史与分支合并关系" className="px-1">
        {commits.map((commit, index) => {
          const { hash, current, branches, remotes, parents } = commit;
          const openCommit = () => onOpen(reviewTabId({ kind: 'commit', projectId, hash }));
          const label = current
            ? branch && branches.includes(branch)
              ? branch
              : 'HEAD'
            : branches[0];
          const refs = [...branches, ...remotes].join(', ');
          const subject = commit.message.split('\n', 1)[0] || hash.slice(0, 7);
          return (
            <li key={hash}>
              <ContextMenu>
                <CommitHoverCard commit={commit} now={graph.dataUpdatedAt} projectId={projectId}>
                  <ContextMenuTrigger asChild>
                    <button
                      aria-current={selected === hash || undefined}
                      aria-description={[
                        hash.slice(0, 7),
                        current && '当前提交',
                        parents.length > 1 && '合并提交',
                        refs,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                      className={cn(
                        'flex w-full min-w-0 items-center gap-1.5 rounded-chip px-2 text-left text-ui-callout text-ink hover:bg-hover focus-visible:ring-2 focus-visible:ring-accent',
                        selected === hash && 'bg-selected hover:bg-selected',
                      )}
                      onClick={openCommit}
                      ref={current ? head : undefined}
                      type="button"
                    >
                      <GraphNode row={rows[index]!} columns={columns} current={current} />
                      <span className="min-w-0 flex-1 truncate">
                        <span className={current ? 'font-semibold' : undefined}>{subject}</span>
                        <span className="ml-1.5 text-ui-caption text-ink-2">{commit.author}</span>
                      </span>
                      {(label || remotes.length > 0) && (
                        <span
                          className={cn(
                            'flex max-w-2/5 items-center gap-1 rounded-full px-1.5 py-0.5 text-ui-caption',
                            current ? 'bg-accent-tint text-accent-ink' : 'bg-hover text-ink-2',
                          )}
                          title={refs || label}
                        >
                          {remotes.length > 0 && (
                            <CloudIcon aria-hidden className="size-4 shrink-0" />
                          )}
                          <span className="truncate">{label ?? remotes[0]}</span>
                        </span>
                      )}
                    </button>
                  </ContextMenuTrigger>
                </CommitHoverCard>
                <ContextMenuContent>
                  <CommitMenuItems commit={commit} onOpen={openCommit} projectId={projectId} />
                </ContextMenuContent>
              </ContextMenu>
            </li>
          );
        })}
      </ul>
      {graph.data?.hasMore && limit < 10_000 && (
        <button
          className="flex min-h-control-xs w-full items-center rounded-control py-1 pr-3 pl-8 text-left text-ui-callout text-ink-2 hover:bg-hover touch:min-h-control-lg"
          disabled={graph.isFetching}
          onClick={() => setLimit(limit + PROJECT_TIMELINE_PAGE_SIZE)}
          type="button"
        >
          {graph.isFetching ? '正在加载…' : '加载更多'}
        </button>
      )}
    </TimelineSection>
  );
}
