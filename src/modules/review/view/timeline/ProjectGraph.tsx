import { t as i18nT } from '../../../../core/protocol/i18n';
import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowPathIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  CloudIcon,
  TagIcon,
} from '@heroicons/react/24/outline';
import { errorMessage } from '../../../../core/protocol/contract';
import type { TabId } from '../../../../core/protocol/workbench';
import { cn } from '../../../../ui/cn';
import { BranchIcon } from '../../../../ui/BranchIcon';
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
import { CommitHoverCard } from './CommitHoverCard';
import { GraphCommitMenu, GraphActionDialog, type GraphRequest } from './GraphCommitMenu';
import { layoutCommits } from './commit-graph';
import { GraphSyncActions } from './GraphSyncActions';
import { TimelineSection } from './TimelineSection';

const colors = ['text-accent-ink', 'text-warning', 'text-success', 'text-ink-2'];
const tone = (index: number) => colors[index % colors.length];
const laneWidth = 12;
const x = (column: number) => (column + 0.5) * laneWidth;

function CurrentCommitIcon({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden
      className={className}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1"
    >
      <circle cx="8" cy="8" r="7.5" />
      <circle cx="8" cy="8" r="4.5" />
      <circle cx="8" cy="8" r="2" fill="currentColor" stroke="none" />
    </svg>
  );
}

function GraphNode({
  row,
  current,
}: {
  row: ReturnType<typeof layoutCommits>[number];
  current: boolean;
}) {
  const width = row.width * laneWidth;
  const cx = x(row.column);
  const center = `${(cx / width) * 100}%`;
  const merge = row.outgoing.length > 1;
  return (
    <svg
      aria-hidden
      className={cn('h-control-xs shrink-0 touch:h-control-lg', tone(row.color))}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      width={width}
    >
      <svg preserveAspectRatio="none" viewBox={`0 0 ${width} 28`}>
        {row.through.map(({ from, to, color }) => (
          <path
            className={tone(color)}
            d={`M${x(from)} 0 C${x(from)} 16 ${x(to)} 12 ${x(to)} 28`}
            key={from}
          />
        ))}
        {row.connected && <path d={`M${cx} 0 V14`} />}
        {row.outgoing.map(({ to, color }) => (
          <path
            className={tone(color)}
            d={`M${cx} 14 C${cx} 22 ${x(to)} 20 ${x(to)} 28`}
            key={to}
          />
        ))}
      </svg>
      <circle
        className={current || merge ? 'fill-canvas' : 'fill-current'}
        cx={center}
        cy="50%"
        r={current || merge ? 4.5 : 3}
        strokeWidth="2"
      />
      {merge && !current && <circle cx={center} cy="50%" fill="currentColor" r="2" stroke="none" />}
    </svg>
  );
}

export function ProjectGraph({
  projectId,
  activeTab,
  onOpen,
  onRefresh,
}: {
  projectId: string;
  activeTab: TabId | null;
  onOpen: (tabId: TabId) => void;
  onRefresh: () => void;
}) {
  const [open, setOpen] = useState(true);
  const [request, setRequest] = useState<GraphRequest | null>(null);
  const [allBranches, setAllBranches] = useState(true);
  const [limit, setLimit] = useState(PROJECT_TIMELINE_PAGE_SIZE);
  const head = useRef<HTMLButtonElement>(null);
  const graph = useQuery(projectGraphQuery(projectId, allBranches, limit, open));
  const commits = graph.data?.commits ?? [];
  const branch = graph.data?.branch;
  const upstream = graph.data?.upstream;
  const rows = layoutCommits(commits);
  const graphWidth = rows.reduce((max, row) => Math.max(max, row.width), 0) * laneWidth;
  const visibleBranches = new Set([branch, graph.data?.defaultBranch]);
  const target = activeTab && parseReviewTabId(activeTab);
  const selected =
    target &&
    (target.kind === 'commit' || target.kind === 'commit-file') &&
    target.projectId === projectId
      ? target.hash
      : null;
  let message: string | null = null;
  if (graph.error) message = errorMessage(graph.error);
  else if (!graph.data) message = i18nT('review.reading_commit_records');
  else if (!commits.length) message = i18nT('review.no_commit_record');

  return (
    <TimelineSection
      title={i18nT('review.chart')}
      onLoadMore={
        graph.data?.hasMore && limit < 10_000 && !graph.isFetching && !graph.error
          ? () => setLimit(limit + PROJECT_TIMELINE_PAGE_SIZE)
          : undefined
      }
      subtitle={null}
      message={message}
      open={open}
      onToggle={() => setOpen(!open)}
      actions={
        <>
          <div className="flex shrink-0 items-center">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  aria-label={
                    allBranches
                      ? i18nT('review.filter_branches_all_branches')
                      : i18nT('review.filter_branches_current_branch')
                  }
                  className="flex min-h-control-xs shrink-0 items-center gap-1 rounded-control px-1 text-ui-subhead text-ink-2 hover:bg-hover hover:text-ink touch:min-h-control-lg"
                  title={
                    allBranches ? i18nT('review.all_branches') : i18nT('review.current_branch')
                  }
                  type="button"
                >
                  <BranchIcon className="size-4" />
                  <span className="@max-2xs:hidden">
                    {allBranches ? i18nT('review.all') : i18nT('review.current')}
                  </span>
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
                  <DropdownMenuRadioItem value="current">
                    {i18nT('review.current_branch')}
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="all">
                    {i18nT('review.all_branches')}
                  </DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            <IconButton
              aria-label={i18nT('review.locate_the_current_commit')}
              className="@max-3xs:hidden touch:@max-sm:hidden"
              disabled={!commits.some((commit) => commit.current)}
              onClick={() => head.current?.scrollIntoView({ block: 'center' })}
              size="xs"
              title={i18nT('review.locate_the_current_commit')}
            >
              <CurrentCommitIcon className="size-4" />
            </IconButton>
            {graph.data && (
              <GraphSyncActions projectId={projectId} graph={graph.data} onRefresh={onRefresh} />
            )}
            <IconButton
              aria-label={i18nT('review.refresh_chart')}
              disabled={graph.isFetching}
              onClick={onRefresh}
              size="xs"
              title={i18nT('review.refresh_chart')}
            >
              <ArrowPathIcon />
            </IconButton>
          </div>
        </>
      }
    >
      {upstream && (upstream.ahead > 0 || upstream.behind > 0 || upstream.gone) && (
        <div className="flex flex-col px-3 text-ui-subhead text-ink-2" role="status">
          {upstream.gone && (
            <span className="truncate">
              {i18nT('review.the_upstream_branch_no_2')}
              {upstream.remote}/{upstream.branch}
            </span>
          )}
          {upstream.behind > 0 && (
            <span className="flex min-h-control-xs items-center gap-1.5">
              <ArrowDownIcon aria-hidden className="size-4 shrink-0 text-success" />
              {i18nT('review.incoming_changes')}
              {upstream.behind}
              <span className="min-w-0 flex-1 truncate text-ui-caption">
                {upstream.remote}/{upstream.branch}
              </span>
            </span>
          )}
          {upstream.ahead > 0 && (
            <span className="flex min-h-control-xs items-center gap-1.5">
              <ArrowUpIcon aria-hidden className="size-4 shrink-0 text-accent-ink" />
              {i18nT('review.outgoing_changes')}
              {upstream.ahead}
              <span className="min-w-0 flex-1 truncate text-ui-caption">{branch}</span>
            </span>
          )}
        </div>
      )}
      <ul aria-label={i18nT('review.git_commit_history_and')} className="overflow-x-auto px-1">
        {commits.map((commit, index) => {
          const { hash, current, branches, remotes, tags, parents } = commit;
          const openCommit = () => onOpen(reviewTabId({ kind: 'commit', projectId, hash }));
          const refs = [
            ...(current
              ? [
                  {
                    label: i18nT('review.current'),
                    name: branch ?? 'HEAD',
                    Icon: CurrentCommitIcon,
                    color: 'bg-accent-ink',
                    visible: true,
                  },
                ]
              : []),
            ...branches
              .filter((name) => !current || name !== branch)
              .map((name) => ({
                label: i18nT('review.local_branch'),
                name,
                Icon: BranchIcon,
                color: 'bg-warning',
                visible: visibleBranches.has(name),
              })),
            ...remotes.map((name) => ({
              label: i18nT('review.remote_branch'),
              name,
              Icon: CloudIcon,
              color: 'bg-chart-4',
              visible:
                visibleBranches.has(name.slice(name.indexOf('/') + 1)) ||
                (upstream && name === `${upstream.remote}/${upstream.branch}`),
            })),
            ...tags.map((name) => ({
              label: i18nT('review.label'),
              name,
              Icon: TagIcon,
              color: 'bg-success',
              visible: true,
            })),
          ];

          const descriptions = refs.map(({ label, name }) => `${label}：${name}`);
          const badges = refs.filter((ref) => ref.visible);
          const subject = commit.message.split('\n', 1)[0] || hash.slice(0, 7);
          return (
            <li key={hash} style={{ minWidth: `calc(${graphWidth}px + var(--spacing) * 32)` }}>
              <ContextMenu>
                <CommitHoverCard
                  commit={commit}
                  now={graph.dataUpdatedAt}
                  projectId={projectId}
                  references={
                    refs.length > 0 && (
                      <div className="grid max-h-32 gap-1 overflow-y-auto text-ui-subhead wrap-anywhere text-ink-2">
                        {refs.map(({ Icon }, i) => (
                          <p className="flex items-center gap-1" key={descriptions[i]}>
                            <Icon aria-hidden className="size-4 shrink-0" />
                            {descriptions[i]}
                          </p>
                        ))}
                      </div>
                    )
                  }
                >
                  <ContextMenuTrigger asChild>
                    <button
                      aria-current={selected === hash || undefined}
                      aria-description={[
                        hash.slice(0, 7),
                        current && i18nT('review.current_commit'),
                        parents.length > 1 && i18nT('review.merge_commit'),
                        ...descriptions,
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
                      <GraphNode row={rows[index]!} current={current} />
                      <span className="min-w-0 flex-1 truncate">
                        <span className={current ? 'font-semibold' : undefined}>{subject}</span>
                        <span className="ml-1.5 text-ui-caption text-ink-2">{commit.author}</span>
                      </span>
                      {badges.length > 0 && (
                        <span className="flex min-w-0 max-w-3/5 items-center gap-1 overflow-x-auto text-ui-caption text-canvas [scrollbar-width:none]">
                          {badges.map(({ label, name, Icon, color }, i) => (
                            <span
                              key={`${label}：${name}`}
                              title={`${label}：${name}`}
                              aria-label={`${label}：${name}`}
                              role="img"
                              className={cn(
                                'flex min-w-control-xs items-center justify-center gap-0.5 rounded-full px-1 py-0.5',
                                color,
                                i === 0 && 'min-w-14 pr-1.5',
                                i > 0 &&
                                  Icon !== BranchIcon &&
                                  '@max-lg:size-5 @max-lg:min-w-0 @max-lg:shrink-0 @max-lg:p-0',
                              )}
                            >
                              <Icon aria-hidden className="size-4 shrink-0" />
                              <span
                                className={cn(
                                  'min-w-0 truncate',
                                  i > 0 && Icon !== BranchIcon && '@max-lg:hidden',
                                )}
                              >
                                {name}
                              </span>
                            </span>
                          ))}
                        </span>
                      )}
                    </button>
                  </ContextMenuTrigger>
                </CommitHoverCard>
                <ContextMenuContent className="min-w-56">
                  {graph.data && (
                    <GraphCommitMenu
                      commit={commit}
                      graph={graph.data}
                      onOpen={openCommit}
                      projectId={projectId}
                      onRequest={setRequest}
                    />
                  )}
                </ContextMenuContent>
              </ContextMenu>
            </li>
          );
        })}
      </ul>
      {request && (
        <GraphActionDialog
          projectId={projectId}
          request={request}
          onClose={() => setRequest(null)}
          onRefresh={onRefresh}
          onOpen={onOpen}
        />
      )}
    </TimelineSection>
  );
}
