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
      showToast({ variant: 'error', title: '修改时间线失败', description: errorMessage(cause) }),
  });
  const now = timeline.dataUpdatedAt;
  const pinLabel = pinnedPath ? '取消固定时间线' : '固定时间线';
  let message: string | null = null;
  if (path === null) message = '选中一个文件以查看时间线';
  else if (timeline.error) message = errorMessage(timeline.error);
  else if (data === undefined) message = '正在读取时间线…';
  else if (data === null || data.entries.length === 0) message = '这个文件没有版本记录';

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
            aria-label="刷新时间线"
            className="[&_svg]:size-3.5"
            disabled={path === null || !window.delionBot}
            onClick={() => void timeline.refetch({ cancelRefetch: false })}
            size="xs"
            title="刷新时间线"
          >
            <ArrowPathIcon />
          </IconButton>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton
                aria-label="时间线更多操作"
                className="[&_svg]:size-3.5"
                disabled={!window.delionBot}
                ref={moreButton}
                size="xs"
                title="时间线更多操作"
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
                查找要还原的条目...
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
      title="时间线"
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
        <ul aria-label="文件时间线">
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
                      aria-description={isComparisonStart ? '已选作比较起点' : undefined}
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
                      与文件进行比较
                    </ContextMenuItem>
                    <ContextMenuItem onSelect={() => onOpen(tabId)}>
                      与上一个版本比较
                    </ContextMenuItem>
                    <ContextMenuSeparator />
                    {compareWithSelected && (
                      <ContextMenuItem
                        onSelect={() => compare(compareWithSelected, entry.toEventId)}
                      >
                        与已选项目进行比较
                      </ContextMenuItem>
                    )}
                    <ContextMenuItem
                      onSelect={() => setSelectedVersion(isComparisonStart ? null : version)}
                    >
                      选择以进行比较
                    </ContextMenuItem>
                    <ContextMenuSeparator />
                    <ContextMenuItem
                      onSelect={() =>
                        onOpen(reviewTabId({ ...file, kind: 'snapshot', eventId: entry.toEventId }))
                      }
                    >
                      显示内容
                    </ContextMenuItem>
                    <ContextMenuItem
                      disabled={entry.restorable === false}
                      onSelect={() => request('restore')}
                    >
                      还原内容
                    </ContextMenuItem>
                    <ContextMenuSeparator />
                    <ContextMenuItem onSelect={() => request('rename')}>重命名</ContextMenuItem>
                    <ContextMenuItem
                      disabled={index === data.entries.length - 1}
                      onSelect={() => request('delete')}
                      variant="destructive"
                    >
                      删除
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
              ? '还原已删除的文件？'
              : '还原文件内容？'
            : '删除这条记录？'
        }
        description={
          action?.kind === 'restore'
            ? action.recreate
              ? `将用选中版本在原位置恢复「${action.version.path.slice(6)}」。`
              : action.exists
                ? '当前文件将替换为选中版本的内容。'
                : '选中版本已删除此文件。还原会移除当前文件。'
            : '这条记录的修改将合并到上一条记录。'
        }
        confirmLabel={action?.kind === 'restore' ? '还原' : '删除'}
        destructive={!action?.recreate}
        onConfirm={() => {
          if (action) mutation.mutate(action);
        }}
      />
    </TimelineSection>
  );
}
