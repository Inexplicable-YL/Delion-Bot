import { t as i18nT } from '../../../../core/protocol/i18n';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowPathIcon, BookmarkIcon, FunnelIcon } from '@heroicons/react/24/outline';
import { BookmarkIcon as BookmarkSolidIcon } from '@heroicons/react/24/solid';
import type { TabId } from '../../../../core/protocol/workbench';
import { errorMessage } from '../../../../core/protocol/contract';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '../../../../ui/ContextMenu';
import { ConfirmDialog } from '../../../../ui/Dialog';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
  useAfterMenuClose,
} from '../../../../ui/DropdownMenu';
import { IconButton } from '../../../../ui/IconButton';
import { showToast } from '../../../../ui/Toast';
import { reviewClient } from '../client';
import { CommitHoverCard, CommitMenuItems } from './CommitHoverCard';
import { PROJECT_TIMELINE_PAGE_SIZE, projectTimelineQuery } from '../queries';
import {
  reviewTabId,
  timelineEntryName,
  type ProjectVersionRef,
  type ReviewTabTarget,
} from '../tab/tab-id';
import {
  relativeTime,
  TimelineRenameDialog,
  TimelineRow,
  TimelineSection,
} from './TimelineSection';
import { basenameOf } from '../file-paths';

const sources = [
  { id: 'local', label: 'review.local_history' },
  { id: 'git', label: 'review.git_history' },
] as const;

type Source = (typeof sources)[number]['id'];
type Timeline = Awaited<ReturnType<typeof reviewClient.projectTimeline>>;
type LocalEntry = Timeline['local'][number];
type Commit = NonNullable<Timeline['git']>['commits'][number];
type Item = { kind: 'local'; entry: LocalEntry } | { kind: 'git'; commit: Commit };
type Selection = { path: string; ref: ProjectVersionRef; id: string };
type LocalAction = { kind: 'rename' | 'delete' | 'restore'; eventId: string; exists: boolean };

const itemAt = (item: Item) => (item.kind === 'local' ? item.entry.at : item.commit.at);
const itemId = (item: Item) => (item.kind === 'local' ? item.entry.fromEventId : item.commit.hash);
const subject = (message: string) => message.split('\n', 1)[0] ?? '';

function mergedItems(data: Timeline, excluded: ReadonlySet<Source>): Item[] {
  const commits = excluded.has('git') ? [] : (data.git?.commits ?? []);
  const cutoff = data.git?.hasMore && commits.length ? Date.parse(commits.at(-1)!.at) : -Infinity;
  const local = excluded.has('local')
    ? []
    : data.local.filter((entry) => Date.parse(entry.at) >= cutoff);
  return [
    ...local.map((entry): Item => ({ kind: 'local', entry })),
    ...commits.map((commit): Item => ({ kind: 'git', commit })),
  ].sort((left, right) => Date.parse(itemAt(right)) - Date.parse(itemAt(left)));
}

export function ProjectTimeline({
  projectId,
  selectedPath,
  activeTab,
  onOpen,
}: {
  projectId: string;
  selectedPath: string | null;
  activeTab: TabId | null;
  onOpen: (tabId: TabId) => void;
}) {
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState<{ path: string | null } | null>(null);
  const [excluded, setExcluded] = useState<ReadonlySet<Source>>(new Set());
  const [page, setPage] = useState<{ path: string | null; limit: number } | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [action, setAction] = useState<LocalAction | null>(null);
  const [draft, setDraft] = useState('');
  const queryClient = useQueryClient();
  const afterMenuClose = useAfterMenuClose();
  const path = pinned ? pinned.path : selectedPath;
  const limit = page?.path === path ? page.limit : PROJECT_TIMELINE_PAGE_SIZE;
  const timeline = useQuery(projectTimelineQuery(projectId, path, Math.min(limit, 10_000), open));
  const data = timeline.data;
  const history = data ? mergedItems(data, excluded) : [];
  const items = history.slice(0, limit);
  const hasMore =
    history.length > limit || (data?.git?.hasMore && !excluded.has('git') && limit < 10_000);
  const selected = selection?.path === path ? selection : null;
  const mutation = useMutation({
    mutationFn: (request: LocalAction) => {
      const version = { projectId, path: path!, eventId: request.eventId };
      return request.kind === 'restore'
        ? reviewClient.restoreProjectFileVersion(version)
        : reviewClient.editProjectFileTimeline({
            ...version,
            name: request.kind === 'rename' ? draft.trim() : null,
          });
    },
    onSuccess: () => setAction(null),
    onError: (cause) =>
      showToast({
        variant: 'error',
        title: i18nT('review.failed_to_modify_timeline'),
        description: errorMessage(cause),
      }),
  });
  const now = timeline.dataUpdatedAt;
  const pinLabel = pinned ? i18nT('review.unpin_timeline') : i18nT('review.fixed_timeline');
  let message: string | null = null;
  if (timeline.error) message = errorMessage(timeline.error);
  else if (data === undefined) message = i18nT('review.loading_timeline');
  else if (excluded.size === sources.length) message = i18nT('review.all_timeline_sources_have');
  else if (path === null && !data.git) message = i18nT('review.select_a_file_to');
  else if (items.length === 0)
    message = path === null ? i18nT('review.no_commit_record') : i18nT('review.this_file_has_no_3');

  const openTarget = (target: ReviewTabTarget) => onOpen(reviewTabId(target));
  const compare = (from: ProjectVersionRef, to: ProjectVersionRef | null) => {
    const target = { kind: 'project-comparison' as const, projectId, path: path!, from, to };
    if (to === null)
      void queryClient.invalidateQueries({ queryKey: ['review', 'project-review', target] });
    openTarget(target);
  };
  const commitFile = (commit: Commit) => {
    const file = commit.file ?? { path: `${data!.git!.prefix}${data!.path!}` };
    return {
      kind: 'commit-file' as const,
      projectId,
      hash: commit.hash,
      path: file.path,
      ...('oldPath' in file && file.oldPath && { oldPath: file.oldPath }),
      ...(path && { file: path }),
    };
  };
  const selectionMenu = (ref: ProjectVersionRef, id: string) => (
    <>
      <ContextMenuSeparator />
      {selected && selected.id !== id && (
        <ContextMenuItem onSelect={() => compare(selected.ref, ref)}>
          {i18nT('review.compare_with_selected_items')}
        </ContextMenuItem>
      )}
      <ContextMenuItem
        onSelect={() => setSelection(selected?.id === id ? null : { path: path!, ref, id })}
      >
        {i18nT('review.select_to_compare')}
      </ContextMenuItem>
    </>
  );

  const renderLocal = (entry: LocalEntry, oldest: boolean) => {
    const target = {
      kind: 'project-version' as const,
      projectId,
      path: path!,
      fromEventId: entry.fromEventId,
      toEventId: entry.toEventId,
    };
    const tabId = reviewTabId(target);
    const ref: ProjectVersionRef = { kind: 'local', eventId: entry.toEventId };
    const name = timelineEntryName(entry);
    const request = (kind: LocalAction['kind']) =>
      afterMenuClose.defer(() => {
        if (kind === 'rename') setDraft(name);
        setAction({
          kind,
          eventId: kind === 'restore' ? entry.toEventId : entry.fromEventId,
          exists: entry.exists,
        });
      });
    return {
      row: {
        caption: entry.source.kind === 'agent' ? 'Agent' : undefined,
        current: activeTab === tabId,
        marker: 'local' as const,
        name,
        onClick: () =>
          selected && selected.id !== entry.fromEventId
            ? compare(selected.ref, ref)
            : onOpen(tabId),
      },
      menu: (
        <>
          <ContextMenuItem onSelect={() => compare(ref, null)}>
            {i18nT('review.compare_with_file')}
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => onOpen(tabId)}>
            {i18nT('review.compare_with_previous_version')}
          </ContextMenuItem>
          {selectionMenu(ref, entry.fromEventId)}
          <ContextMenuSeparator />
          <ContextMenuItem
            onSelect={() =>
              openTarget({
                kind: 'project-snapshot',
                projectId,
                path: path!,
                eventId: entry.toEventId,
              })
            }
          >
            {i18nT('review.show_content')}
          </ContextMenuItem>
          <ContextMenuItem disabled={!entry.restorable} onSelect={() => request('restore')}>
            {i18nT('review.restore_content')}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={() => request('rename')}>
            {i18nT('review.rename')}
          </ContextMenuItem>
          <ContextMenuItem
            disabled={oldest}
            onSelect={() => request('delete')}
            variant="destructive"
          >
            {i18nT('review.delete')}
          </ContextMenuItem>
        </>
      ),
    };
  };

  const renderCommit = (commit: Commit) => {
    const commitTab = reviewTabId({ kind: 'commit', projectId, hash: commit.hash });
    const changesTab = path === null ? null : reviewTabId(commitFile(commit));
    const ref: ProjectVersionRef = { kind: 'git', hash: commit.hash };
    return {
      row: {
        caption: commit.author,
        current: activeTab === (changesTab ?? commitTab),
        marker: 'git' as const,
        name: subject(commit.message),
        onClick: () =>
          selected && path !== null && selected.id !== commit.hash
            ? compare(selected.ref, ref)
            : onOpen(changesTab ?? commitTab),
      },
      menu: (
        <>
          {changesTab && (
            <ContextMenuItem onSelect={() => onOpen(changesTab)}>
              {i18nT('review.open_changes')}
            </ContextMenuItem>
          )}
          <CommitMenuItems commit={commit} onOpen={() => onOpen(commitTab)} projectId={projectId}>
            {path !== null && selectionMenu(ref, commit.hash)}
          </CommitMenuItems>
        </>
      ),
    };
  };

  const oldestLocal = data?.local.at(-1)?.fromEventId;
  const times = items.map((item) => relativeTime(Date.parse(itemAt(item)), now));

  return (
    <TimelineSection
      actions={
        <>
          <IconButton
            aria-label={pinLabel}
            aria-pressed={pinned !== null}
            className="aria-pressed:bg-transparent aria-pressed:hover:bg-hover [&_svg]:size-3.5"
            onClick={() => setPinned(pinned ? null : { path })}
            size="xs"
            title={pinLabel}
          >
            {pinned ? <BookmarkSolidIcon /> : <BookmarkIcon />}
          </IconButton>
          <IconButton
            aria-label={i18nT('review.refresh_timeline')}
            className="[&_svg]:size-3.5"
            disabled={!window.nisyro}
            onClick={() => void timeline.refetch({ cancelRefetch: false })}
            size="xs"
            title={i18nT('review.refresh_timeline')}
          >
            <ArrowPathIcon />
          </IconButton>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton
                aria-label={i18nT('review.filter_timeline')}
                className="[&_svg]:size-3.5"
                size="xs"
                title={i18nT('review.filter_timeline')}
              >
                <FunnelIcon />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {sources.map((source) => (
                <DropdownMenuCheckboxItem
                  checked={!excluded.has(source.id)}
                  key={source.id}
                  onCheckedChange={(checked) =>
                    setExcluded((current) =>
                      checked
                        ? new Set([...current].filter((id) => id !== source.id))
                        : new Set([...current, source.id]),
                    )
                  }
                  onSelect={(event) => event.preventDefault()}
                >
                  {i18nT(source.label)}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      }
      message={message}
      onLoadMore={
        hasMore && !timeline.isFetching && !timeline.error
          ? () => setPage({ path, limit: limit + PROJECT_TIMELINE_PAGE_SIZE })
          : undefined
      }
      onToggle={() => setOpen((value) => !value)}
      open={open}
      subtitle={path === null ? 'Workspace' : basenameOf(path)}
      title={i18nT('review.timeline')}
    >
      {items.length > 0 && (
        <ul
          aria-label={
            path === null ? i18nT('review.project_timeline') : i18nT('review.file_timeline')
          }
        >
          {items.map((item, index) => {
            const { row, menu } =
              item.kind === 'local'
                ? renderLocal(item.entry, item.entry.fromEventId === oldestLocal)
                : renderCommit(item.commit);
            const at = itemAt(item);
            const time = times[index]!;
            const trigger = (
              <ContextMenuTrigger asChild>
                <TimelineRow
                  {...row}
                  aria-description={
                    selected?.id === itemId(item)
                      ? i18nT('review.selected_as_comparison_starting')
                      : undefined
                  }
                  at={at}
                  highlighted={selected?.id === itemId(item)}
                  time={time === times[index - 1] ? null : time}
                />
              </ContextMenuTrigger>
            );

            return (
              <li key={`${item.kind}:${itemId(item)}`}>
                <ContextMenu>
                  {item.kind === 'git' ? (
                    <CommitHoverCard commit={item.commit} now={now} projectId={projectId}>
                      {trigger}
                    </CommitHoverCard>
                  ) : (
                    trigger
                  )}
                  <ContextMenuContent onCloseAutoFocus={afterMenuClose.onCloseAutoFocus}>
                    {menu}
                  </ContextMenuContent>
                </ContextMenu>
              </li>
            );
          })}
        </ul>
      )}
      <TimelineRenameDialog
        busy={mutation.isPending}
        draft={draft}
        onCancel={() => setAction(null)}
        onDraftChange={setDraft}
        onSubmit={() => {
          if (action) mutation.mutate(action);
        }}
        open={action?.kind === 'rename'}
      />
      <ConfirmDialog
        busy={mutation.isPending}
        open={action !== null && action.kind !== 'rename'}
        onOpenChange={(next) => {
          if (!next && !mutation.isPending) setAction(null);
        }}
        title={
          action?.kind === 'restore'
            ? i18nT('review.restore_file_contents')
            : i18nT('review.delete_this_record')
        }
        description={
          action?.kind === 'restore'
            ? action.exists
              ? i18nT('review.the_current_file_will')
              : i18nT('review.this_file_has_been')
            : i18nT('review.modifications_to_this_record')
        }
        confirmLabel={action?.kind === 'restore' ? i18nT('review.restore') : i18nT('review.delete')}
        destructive
        onConfirm={() => {
          if (action) mutation.mutate(action);
        }}
      />
    </TimelineSection>
  );
}
