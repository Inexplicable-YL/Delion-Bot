import { t as i18nT } from '../../../../core/protocol/i18n';
import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowPathIcon, BookmarkIcon, EllipsisHorizontalIcon } from '@heroicons/react/24/outline';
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
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  useAfterMenuClose,
} from '../../../../ui/DropdownMenu';
import { IconButton } from '../../../../ui/IconButton';
import { showToast } from '../../../../ui/Toast';
import { reviewClient } from '../client';
import { FileTimelineRestorePicker } from './FileTimelineRestorePicker';
import { fileTimelineQuery, PROJECT_TIMELINE_PAGE_SIZE } from '../queries';
import { reviewTabId, timelineEntryName } from '../tab/tab-id';
import {
  relativeTime,
  TimelineRenameDialog,
  TimelineRow,
  TimelineSection,
} from './TimelineSection';
import { basenameOf } from '../file-paths';

type Version = { sessionId: string; path: string; eventId: string };
type TimelineAction = {
  kind: 'rename' | 'delete' | 'restore';
  version: Version;
  exists: boolean;
  recreate?: boolean;
};

export function FileTimeline({
  selectedPath,
  activeTab,
  onOpen,
}: {
  selectedPath: string | null;
  activeTab: TabId | null;
  onOpen: (tabId: TabId) => void;
}) {
  const [open, setOpen] = useState(false);
  const [pinnedPath, setPinnedPath] = useState<string | null>(null);
  const [selectedVersion, setSelectedVersion] = useState<Version | null>(null);
  const [action, setAction] = useState<TimelineAction | null>(null);
  const [draft, setDraft] = useState('');
  const [restorePickerOpen, setRestorePickerOpen] = useState(false);
  const moreButton = useRef<HTMLButtonElement>(null);
  const queryClient = useQueryClient();
  const afterMenuClose = useAfterMenuClose();
  const path = pinnedPath ?? selectedPath;
  const [page, setPage] = useState<{ path: string | null; limit: number } | null>(null);
  const limit = page?.path === path ? page.limit : PROJECT_TIMELINE_PAGE_SIZE;
  const timeline = useQuery(fileTimelineQuery(path, open));
  const data = timeline.data;
  const comparisonStart =
    selectedVersion?.sessionId === data?.sessionId && selectedVersion?.path === data?.path
      ? data?.entries.find((entry) => entry.fromEventId === selectedVersion?.eventId)
      : undefined;
  const mutation = useMutation({
    mutationFn: (request: TimelineAction) =>
      request.kind === 'restore'
        ? reviewClient.restoreFileVersion(request.version)
        : reviewClient.editFileTimeline({
            ...request.version,
            name: request.kind === 'rename' ? draft.trim() : null,
          }),
    onSuccess: (_result, request) => {
      setAction(null);
      if (request.kind === 'restore') setRestorePickerOpen(false);
    },
    onError: (cause) =>
      showToast({
        variant: 'error',
        title: i18nT('review.failed_to_modify_timeline'),
        description: errorMessage(cause),
      }),
  });
  const now = timeline.dataUpdatedAt;
  const pinLabel = pinnedPath ? i18nT('review.unpin_timeline') : i18nT('review.fixed_timeline');
  let message: string | null = null;
  if (path === null) message = i18nT('review.select_a_file_to');
  else if (timeline.error) message = errorMessage(timeline.error);
  else if (data === undefined) message = i18nT('review.loading_timeline');
  else if (data === null || data.entries.length === 0) message = i18nT('review.this_file_has_no_4');

  return (
    <TimelineSection
      actions={
        <>
          <IconButton
            aria-label={pinLabel}
            aria-pressed={pinnedPath !== null}
            className="aria-pressed:bg-transparent aria-pressed:hover:bg-hover [&_svg]:size-3.5"
            disabled={path === null}
            onClick={() => setPinnedPath(pinnedPath ? null : path)}
            size="xs"
            title={pinLabel}
          >
            {pinnedPath ? <BookmarkSolidIcon /> : <BookmarkIcon />}
          </IconButton>
          <IconButton
            aria-label={i18nT('review.refresh_timeline')}
            className="[&_svg]:size-3.5"
            disabled={path === null || !window.nisyro}
            onClick={() => void timeline.refetch({ cancelRefetch: false })}
            size="xs"
            title={i18nT('review.refresh_timeline')}
          >
            <ArrowPathIcon />
          </IconButton>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton
                aria-label={i18nT('review.more_actions_on_timeline')}
                className="[&_svg]:size-3.5"
                disabled={!window.nisyro}
                ref={moreButton}
                size="xs"
                title={i18nT('review.more_actions_on_timeline')}
              >
                <EllipsisHorizontalIcon />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" onCloseAutoFocus={afterMenuClose.onCloseAutoFocus}>
              <DropdownMenuItem
                onSelect={() =>
                  afterMenuClose.defer(() => {
                    moreButton.current?.focus();
                    setRestorePickerOpen(true);
                  })
                }
              >
                {i18nT('review.find_items_to_restore')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      }
      message={message}
      onLoadMore={
        data && data.entries.length > limit
          ? () => setPage({ path, limit: limit + PROJECT_TIMELINE_PAGE_SIZE })
          : undefined
      }
      onToggle={() => setOpen((value) => !value)}
      open={open}
      subtitle={path && basenameOf(path)}
      title={i18nT('review.timeline')}
    >
      {restorePickerOpen && (
        <FileTimelineRestorePicker
          onClose={() => setRestorePickerOpen(false)}
          onRestore={(version, deleted) =>
            setAction({ kind: 'restore', version, exists: true, recreate: deleted })
          }
        />
      )}
      {data && data.entries.length > 0 && (
        <ul aria-label={i18nT('review.file_timeline')}>
          {data.entries.slice(0, limit).map((entry, index, entries) => {
            const time = relativeTime(Date.parse(entry.at), now);
            const previous = entries[index - 1];
            const file = { sessionId: data.sessionId, path: data.path };
            const version = { ...file, eventId: entry.fromEventId };
            const name = timelineEntryName(entry);
            const isComparisonStart = comparisonStart?.fromEventId === entry.fromEventId;
            const compareWithSelected =
              comparisonStart && !isComparisonStart ? comparisonStart.toEventId : null;
            const tabId = reviewTabId({
              ...file,
              kind: 'version',
              fromEventId: entry.fromEventId,
              toEventId: entry.toEventId,
            });
            const compare = (fromEventId: string, toEventId: string | null) => {
              const target = { ...file, kind: 'comparison' as const, fromEventId, toEventId };
              if (toEventId === null)
                void queryClient.invalidateQueries({
                  queryKey: ['review', 'timeline-review', target],
                });
              onOpen(reviewTabId(target));
            };
            const request = (kind: TimelineAction['kind']) =>
              afterMenuClose.defer(() => {
                if (kind === 'rename') setDraft(name);
                setAction({
                  kind,
                  version: kind === 'restore' ? { ...file, eventId: entry.toEventId } : version,
                  exists: entry.exists,
                });
              });
            return (
              <li key={entry.fromEventId}>
                <ContextMenu>
                  <ContextMenuTrigger asChild>
                    <TimelineRow
                      aria-description={
                        isComparisonStart
                          ? i18nT('review.selected_as_comparison_starting')
                          : undefined
                      }
                      at={entry.at}
                      caption={entry.source.kind === 'agent' ? 'Agent' : undefined}
                      current={activeTab === tabId}
                      highlighted={isComparisonStart}
                      marker="local"
                      name={name}
                      onClick={() =>
                        compareWithSelected
                          ? compare(compareWithSelected, entry.toEventId)
                          : onOpen(tabId)
                      }
                      time={
                        previous && relativeTime(Date.parse(previous.at), now) === time
                          ? null
                          : time
                      }
                    />
                  </ContextMenuTrigger>
                  <ContextMenuContent onCloseAutoFocus={afterMenuClose.onCloseAutoFocus}>
                    <ContextMenuItem onSelect={() => compare(entry.toEventId, null)}>
                      {i18nT('review.compare_with_file')}
                    </ContextMenuItem>
                    <ContextMenuItem onSelect={() => onOpen(tabId)}>
                      {i18nT('review.compare_with_previous_version')}
                    </ContextMenuItem>
                    <ContextMenuSeparator />
                    {compareWithSelected && (
                      <ContextMenuItem
                        onSelect={() => compare(compareWithSelected, entry.toEventId)}
                      >
                        {i18nT('review.compare_with_selected_items')}
                      </ContextMenuItem>
                    )}
                    <ContextMenuItem
                      onSelect={() => setSelectedVersion(isComparisonStart ? null : version)}
                    >
                      {i18nT('review.select_to_compare')}
                    </ContextMenuItem>
                    <ContextMenuSeparator />
                    <ContextMenuItem
                      onSelect={() =>
                        onOpen(reviewTabId({ ...file, kind: 'snapshot', eventId: entry.toEventId }))
                      }
                    >
                      {i18nT('review.show_content')}
                    </ContextMenuItem>
                    <ContextMenuItem
                      disabled={entry.restorable === false}
                      onSelect={() => request('restore')}
                    >
                      {i18nT('review.restore_content')}
                    </ContextMenuItem>
                    <ContextMenuSeparator />
                    <ContextMenuItem onSelect={() => request('rename')}>
                      {i18nT('review.rename')}
                    </ContextMenuItem>
                    <ContextMenuItem
                      disabled={index === data.entries.length - 1}
                      onSelect={() => request('delete')}
                      variant="destructive"
                    >
                      {i18nT('review.delete')}
                    </ContextMenuItem>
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
        onOpenChange={(open) => {
          if (!open && !mutation.isPending) setAction(null);
        }}
        title={
          action?.kind === 'restore'
            ? action.recreate
              ? i18nT('review.restore_deleted_files')
              : i18nT('review.restore_file_contents')
            : i18nT('review.delete_this_record')
        }
        description={
          action?.kind === 'restore'
            ? action.recreate
              ? i18nT('review.will_be_restored_in', { value0: action.version.path.slice(6) })
              : action.exists
                ? i18nT('review.the_current_file_will')
                : i18nT('review.this_file_has_been')
            : i18nT('review.modifications_to_this_record')
        }
        confirmLabel={action?.kind === 'restore' ? i18nT('review.restore') : i18nT('review.delete')}
        destructive={!action?.recreate}
        onConfirm={() => {
          if (action) mutation.mutate(action);
        }}
      />
    </TimelineSection>
  );
}
