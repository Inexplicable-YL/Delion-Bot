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
import { CommitHoverCard } from './CommitHoverCard';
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
  { id: 'local', label: '本地历史记录' },
  { id: 'git', label: 'Git 历史记录' },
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
  const [limit, setLimit] = useState(PROJECT_TIMELINE_PAGE_SIZE);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [action, setAction] = useState<LocalAction | null>(null);
  const [draft, setDraft] = useState('');
  const queryClient = useQueryClient();
  const afterMenuClose = useAfterMenuClose();
  const path = pinned ? pinned.path : selectedPath;
  const timeline = useQuery(projectTimelineQuery(projectId, path, limit, open));
  const data = timeline.data;
  const items = data ? mergedItems(data, excluded) : [];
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
      showToast({ variant: 'error', title: '修改时间线失败', description: errorMessage(cause) }),
  });
  const now = timeline.dataUpdatedAt;
  const pinLabel = pinned ? '取消固定时间线' : '固定时间线';
  let message: string | null = null;
  if (timeline.error) message = errorMessage(timeline.error);
  else if (data === undefined) message = '正在读取时间线…';
  else if (excluded.size === sources.length) message = '所有时间线来源均已被筛选掉';
  else if (path === null && !data.git) message = '选中一个文件以查看时间线';
  else if (items.length === 0) message = path === null ? '没有提交记录' : '这个文件没有时间线记录';

  const openTarget = (target: ReviewTabTarget) => onOpen(reviewTabId(target));
  const compare = (from: ProjectVersionRef, to: ProjectVersionRef | null) => {
    const target = { kind: 'project-comparison' as const, projectId, path: path!, from, to };
    if (to === null)
      void queryClient.invalidateQueries({ queryKey: ['review', 'project-review', target] });
    openTarget(target);
  };
  const copy = (text: string, title: string) =>
    navigator.clipboard.writeText(text).then(
      () => showToast({ variant: 'success', title }),
      (cause: unknown) =>
        showToast({ variant: 'error', title: '复制失败', description: errorMessage(cause) }),
    );
  const openUrl = (url: string) => window.open(url, '_blank', 'noopener,noreferrer');
  const openOnGitHub = (hash: string) =>
    reviewClient.projectCommitUrl({ projectId, hash }).then(
      (url) =>
        url ? openUrl(url) : showToast({ variant: 'error', title: '没有找到 GitHub 远程仓库' }),
      (cause: unknown) =>
        showToast({ variant: 'error', title: '无法打开 GitHub', description: errorMessage(cause) }),
    );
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
          与已选项目进行比较
        </ContextMenuItem>
      )}
      <ContextMenuItem
        onSelect={() => setSelection(selected?.id === id ? null : { path: path!, ref, id })}
      >
        选择以进行比较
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
          <ContextMenuItem onSelect={() => compare(ref, null)}>与文件进行比较</ContextMenuItem>
          <ContextMenuItem onSelect={() => onOpen(tabId)}>与上一个版本比较</ContextMenuItem>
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
            显示内容
          </ContextMenuItem>
          <ContextMenuItem disabled={!entry.restorable} onSelect={() => request('restore')}>
            还原内容
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={() => request('rename')}>重命名</ContextMenuItem>
          <ContextMenuItem
            disabled={oldest}
            onSelect={() => request('delete')}
            variant="destructive"
          >
            删除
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
            <ContextMenuItem onSelect={() => onOpen(changesTab)}>打开更改</ContextMenuItem>
          )}
          <ContextMenuItem onSelect={() => onOpen(commitTab)}>打开提交</ContextMenuItem>
          <ContextMenuItem onSelect={() => void openOnGitHub(commit.hash)}>
            在 GitHub 上打开
          </ContextMenuItem>
          {path !== null && selectionMenu(ref, commit.hash)}
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={() => void copy(commit.hash, '已复制提交哈希')}>
            复制提交哈希
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => void copy(commit.message, '已复制提交消息')}>
            复制提交消息
          </ContextMenuItem>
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
            aria-label="刷新时间线"
            className="[&_svg]:size-3.5"
            disabled={!window.delionBot}
            onClick={() => void timeline.refetch({ cancelRefetch: false })}
            size="xs"
            title="刷新时间线"
          >
            <ArrowPathIcon />
          </IconButton>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton
                aria-label="筛选时间线"
                className="[&_svg]:size-3.5"
                size="xs"
                title="筛选时间线"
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
                  {source.label}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      }
      message={message}
      onToggle={() => setOpen((value) => !value)}
      open={open}
      subtitle={path === null ? 'Workspace' : basenameOf(path)}
      title="时间线"
    >
      {items.length > 0 && (
        <ul aria-label={path === null ? '项目时间线' : '文件时间线'}>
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
                  aria-description={selected?.id === itemId(item) ? '已选作比较起点' : undefined}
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
                    <CommitHoverCard
                      commit={item.commit}
                      now={now}
                      onCopy={(text, title) => void copy(text, title)}
                      onOpenOnGitHub={openUrl}
                      projectId={projectId}
                    >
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
      {data?.git?.hasMore && !excluded.has('git') && (
        <button
          className="flex min-h-control-xs w-full items-center rounded-control py-1 pr-3 pl-8 text-left text-ui-callout text-ink-2 hover:bg-hover touch:min-h-control-lg"
          disabled={timeline.isFetching}
          onClick={() => setLimit((current) => current + PROJECT_TIMELINE_PAGE_SIZE)}
          type="button"
        >
          {timeline.isFetching ? '正在加载…' : '加载更多'}
        </button>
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
        title={action?.kind === 'restore' ? '还原文件内容？' : '删除这条记录？'}
        description={
          action?.kind === 'restore'
            ? action.exists
              ? '当前文件将替换为选中版本的内容。'
              : '选中版本已删除此文件。还原会移除当前文件。'
            : '这条记录的修改将合并到上一条记录。'
        }
        confirmLabel={action?.kind === 'restore' ? '还原' : '删除'}
        destructive
        onConfirm={() => {
          if (action) mutation.mutate(action);
        }}
      />
    </TimelineSection>
  );
}
