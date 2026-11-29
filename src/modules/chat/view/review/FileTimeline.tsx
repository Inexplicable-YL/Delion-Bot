import { useId, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowPathIcon, BookmarkIcon, EllipsisHorizontalIcon } from '@heroicons/react/24/outline';
import { BookmarkIcon as BookmarkSolidIcon } from '@heroicons/react/24/solid';
import type { TabId } from '../../../../app/module';
import { errorMessage } from '../../../../core/protocol/contract';
import { cn } from '../../../../ui/cn';
import { CollapseChevron } from '../../../../ui/Collapse';
import { Button } from '../../../../ui/Button';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '../../../../ui/ContextMenu';
import {
  ConfirmDialog,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogTitle,
} from '../../../../ui/Dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  useAfterMenuClose,
} from '../../../../ui/DropdownMenu';
import { IconButton } from '../../../../ui/IconButton';
import { Input } from '../../../../ui/Input';
import { Resizer } from '../../../../ui/Resizer';
import { showToast } from '../../../../ui/Toast';
import { chatClient } from '../client';
import { FileTimelineRestorePicker } from './FileTimelineRestorePicker';
import { fileTimelineQuery } from './review-queries';
import { reviewTabId, timelineEntryName } from './tab-id';
import { basenameOf } from './ViewUtils';

const timeFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'medium' });
const dateFormat = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric' });
const relativeFormat = new Intl.RelativeTimeFormat('zh-CN', { numeric: 'auto', style: 'short' });
const MIN_FILES_HEIGHT = 96;
const MIN_TIMELINE_HEIGHT = 28;

type Version = { sessionId: string; path: string; eventId: string };
type TimelineAction = {
  kind: 'rename' | 'delete' | 'restore';
  version: Version;
  exists: boolean;
  recreate?: boolean;
};

function relativeTime(at: number, now: number): string {
  const seconds = Math.floor(Math.max(0, now - at) / 1000);
  if (seconds < 5) return '现在';
  if (seconds < 60) return relativeFormat.format(-seconds, 'second');
  if (seconds < 3600) return relativeFormat.format(-Math.floor(seconds / 60), 'minute');
  if (seconds < 86_400) return relativeFormat.format(-Math.floor(seconds / 3600), 'hour');
  if (seconds < 604_800) return relativeFormat.format(-Math.floor(seconds / 86_400), 'day');
  return dateFormat.format(at);
}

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
  const [listHeight, setListHeight] = useState<number | null>(null);
  const [sizes, setSizes] = useState({ available: 0, chrome: 0, content: 0 });
  const moreButton = useRef<HTMLButtonElement>(null);
  const queryClient = useQueryClient();
  const afterMenuClose = useAfterMenuClose();
  const path = pinnedPath ?? selectedPath;
  const listId = useId();
  const timeline = useQuery(fileTimelineQuery(path, open));
  const data = timeline.data;
  const observeSize = (section: HTMLElement | null) => {
    const parent = section?.parentElement;
    const content = section?.querySelector<HTMLElement>('[data-slot="file-timeline-content"]');
    if (!section || !parent || !content) return;
    const update = () => {
      const height = content.offsetHeight;
      const layout = {
        available: parent.clientHeight,
        chrome: section.offsetHeight - height,
        content: height,
      };
      setSizes((current) =>
        current.available === layout.available &&
        current.chrome === layout.chrome &&
        current.content === layout.content
          ? current
          : layout,
      );
    };
    const observer = new ResizeObserver(update);
    observer.observe(parent);
    observer.observe(section);
    observer.observe(content);
    update();
    return () => observer.disconnect();
  };
  const reservedHeight = Math.min(MIN_FILES_HEIGHT, sizes.available / 2);
  const maxHeight = Math.max(0, sizes.available - reservedHeight - sizes.chrome);
  const minHeight = Math.min(MIN_TIMELINE_HEIGHT, maxHeight);
  const comparisonStart =
    selectedVersion?.sessionId === data?.sessionId && selectedVersion?.path === data?.path
      ? data?.entries.find((entry) => entry.fromEventId === selectedVersion?.eventId)
      : undefined;
  const mutation = useMutation({
    mutationFn: (request: TimelineAction) =>
      request.kind === 'restore'
        ? chatClient.restoreFileVersion(request.version)
        : chatClient.editFileTimeline({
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
    <section
      aria-label="时间线"
      className="flex shrink-0 flex-col"
      ref={observeSize}
      style={sizes.available ? { maxHeight: sizes.chrome + maxHeight } : undefined}
    >
      {open && maxHeight > minHeight ? (
        <Resizer
          className="z-raised h-px shrink-0 bg-line"
          label="调整时间线高度"
          max={maxHeight}
          min={minHeight}
          onChange={setListHeight}
          orientation="horizontal"
          reverse
          value={Math.max(minHeight, Math.min(maxHeight, sizes.content))}
        />
      ) : (
        <div aria-hidden="true" className="h-px shrink-0 bg-line" />
      )}
      <div className="flex shrink-0 items-center gap-1 px-2 py-1">
        <h2 className="min-w-0 flex-1">
          <button
            aria-controls={listId}
            aria-expanded={open}
            className="flex min-h-control-xs w-full items-center gap-1 rounded-control px-1 text-left touch:min-h-control-lg"
            onClick={() => setOpen((value) => !value)}
            type="button"
          >
            <CollapseChevron className="text-ink-2" open={open} />
            <span className="flex min-w-0 flex-wrap items-center gap-x-1">
              <span className="shrink-0 text-ui-callout text-ink">时间线</span>
              {path && (
                <span className="max-w-full truncate text-ui-caption text-ink-2" title={path}>
                  {basenameOf(path)}
                </span>
              )}
            </span>
          </button>
        </h2>
        {open && (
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
        )}
      </div>
      {restorePickerOpen && (
        <FileTimelineRestorePicker
          onClose={() => setRestorePickerOpen(false)}
          onRestore={(version, deleted) =>
            setAction({ kind: 'restore', version, exists: true, recreate: deleted })
          }
        />
      )}
      <div
        className={cn('min-h-0 overflow-y-auto pb-1', listHeight === null && 'max-h-56')}
        data-slot="file-timeline-content"
        hidden={!open}
        id={listId}
        style={open && listHeight !== null ? { height: listHeight } : undefined}
      >
        {message && (
          <p className="px-3 py-1 text-ui-subhead text-ink-2" role="status">
            {message}
          </p>
        )}
        {open && data && data.entries.length > 0 && (
          <ul aria-label="文件时间线">
            {data.entries.map((entry, index) => {
              const at = Date.parse(entry.at);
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
                    queryKey: ['chat', 'timeline-review', target],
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
                      <button
                        aria-current={activeTab === tabId || undefined}
                        aria-description={isComparisonStart ? '已选作比较起点' : undefined}
                        className={cn(
                          'flex min-h-control-xs w-full items-center gap-1.5 rounded-control py-1 pr-3 pl-4 text-left text-ui-callout text-ink hover:bg-hover touch:min-h-control-lg',
                          (activeTab === tabId || isComparisonStart) &&
                            'bg-selected hover:bg-selected',
                        )}
                        onClick={() =>
                          compareWithSelected
                            ? compare(compareWithSelected, entry.toEventId)
                            : onOpen(tabId)
                        }
                        type="button"
                      >
                        <span
                          aria-hidden
                          className="size-2.5 shrink-0 rounded-full border-2 border-ink-2"
                        />
                        <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
                          <span className="flex min-w-0 flex-wrap items-center gap-x-1">
                            <span className="min-w-0 wrap-anywhere">{name}</span>
                            {entry.source.kind === 'agent' && (
                              <span className="shrink-0 text-ui-caption text-ink-2">Agent</span>
                            )}
                          </span>
                          <time
                            className="ml-auto text-ui-subhead whitespace-nowrap tabular-nums text-ink-2"
                            dateTime={entry.at}
                            title={timeFormat.format(at)}
                          >
                            {relativeTime(at, now)}
                          </time>
                        </span>
                      </button>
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
                          onOpen(
                            reviewTabId({ ...file, kind: 'snapshot', eventId: entry.toEventId }),
                          )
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
      </div>
      <Dialog
        open={action?.kind === 'rename'}
        onOpenChange={(open) => {
          if (!open && !mutation.isPending) setAction(null);
        }}
      >
        <DialogContent size="sm" aria-describedby={undefined}>
          <DialogTitle>重命名记录</DialogTitle>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (action && draft.trim()) mutation.mutate(action);
            }}
          >
            <Input
              aria-label="记录名称"
              autoFocus
              className="my-4"
              maxLength={120}
              onChange={(event) => setDraft(event.target.value)}
              value={draft}
            />
            <DialogFooter className="mt-0">
              <Button disabled={mutation.isPending} onClick={() => setAction(null)} variant="ghost">
                取消
              </Button>
              <Button disabled={mutation.isPending || !draft.trim()} type="submit">
                保存
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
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
    </section>
  );
}
