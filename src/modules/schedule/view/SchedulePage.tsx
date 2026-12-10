import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ChatBubbleLeftIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  EllipsisHorizontalIcon,
  PencilSquareIcon,
  PlusIcon,
  TrashIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import type { Navigate, NavTargets } from '../../../app/module';
import { errorMessage } from '../../../core/protocol/contract';
import { Button } from '../../../ui/Button';
import { Card } from '../../../ui/Card';
import { cn } from '../../../ui/cn';
import {
  ConfirmDialog,
  Dialog,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '../../../ui/Dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../../../ui/DropdownMenu';
import { EmptyState } from '../../../ui/EmptyState';
import { IconButton } from '../../../ui/IconButton';
import { SearchInput } from '../../../ui/SearchInput';
import { SegmentedControl } from '../../../ui/SegmentedControl';
import { Skeleton } from '../../../ui/Skeleton';
import { showToast } from '../../../ui/Toast';
import { useNow } from '../../../ui/use-now';
import { agentClient, useChatDrafts, useSessions } from '../../chat/view';
import type { ScheduleTask } from '../contract';
import { scheduleClient, scheduleListQuery } from './client';
import { useScheduleDrafts } from './drafts';
import {
  formatScheduleDate,
  formatTiming,
  scheduleStatus,
  taskStatusLabels,
} from './schedule-format';
import { ScheduleEditor } from './ScheduleEditor';
import { ScheduleRecommendations } from './ScheduleRecommendations';
import { ScheduleStatus } from './ScheduleStatus';
import { ScheduleTaskPane } from './ScheduleTaskPane';

const filters = ['enabled', 'paused', 'ended', 'all'] as const;
const filterLabels = { all: '全部', ...taskStatusLabels };
const relative = new Intl.RelativeTimeFormat('zh-CN', { numeric: 'always' });
const defaultPrompt = '请帮我创建一个自动化任务。先确认要执行什么、运行时间和发送到哪个对话。';

function nextRunLabel(value: string, now: number) {
  const minutes = Math.ceil((Date.parse(value) - now) / 60_000);
  if (minutes <= 0) return '即将运行';
  if (minutes < 60) return relative.format(minutes, 'minute');
  if (minutes < 1440) return relative.format(Math.floor(minutes / 60), 'hour');
  return relative.format(Math.floor(minutes / 1440), 'day');
}

function ScheduleRow({
  task,
  selected,
  now,
  onOpen,
}: {
  task: ScheduleTask;
  selected: boolean;
  now: number;
  onOpen: () => void;
}) {
  return (
    <li>
      <Card asChild>
        <button
          type="button"
          aria-pressed={selected}
          onClick={onOpen}
          className={cn(
            'flex w-full min-w-0 items-start gap-3 px-card-ui py-3 text-left hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-ink',
            selected && 'bg-selected',
          )}
        >
          <ClockIcon
            className={cn('mt-0.5 size-5 shrink-0 text-ink-2', selected && 'text-accent-ink')}
            aria-hidden
          />
          <span className="grid min-w-0 flex-1 gap-1">
            <span className="truncate text-ui-headline">{task.title}</span>
            <span className="wrap-anywhere text-ui-callout text-ink-2">
              {formatTiming(task.timing)}
            </span>
            {task.nextAt && (
              <span className="flex flex-wrap gap-x-2 text-ui-caption text-ink-2 tabular-nums">
                <span>
                  下次 <time dateTime={task.nextAt}>{formatScheduleDate(task.nextAt)}</time>
                </span>
                <span>{nextRunLabel(task.nextAt, now)}</span>
              </span>
            )}
          </span>
          <span className="flex max-w-full shrink-0 flex-wrap items-center justify-end gap-2">
            <ScheduleStatus task={task} />
            <ChevronRightIcon aria-hidden className="hidden size-4 text-ink-2 @sm:block" />
          </span>
        </button>
      </Card>
    </li>
  );
}

function ScheduleCatalog({
  initialTaskId,
  navigate,
}: {
  initialTaskId?: string;
  navigate: Navigate;
}) {
  const catalog = useQuery(scheduleListQuery);
  const queryClient = useQueryClient();
  const now = useNow(30_000);
  const [filter, setFilter] = useState<(typeof filters)[number]>(initialTaskId ? 'all' : 'enabled');
  const [search, setSearch] = useState('');
  const [scrolled, setScrolled] = useState(false);
  const [selection, setSelection] = useState(initialTaskId);
  const [creating, setCreating] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const currentTasks = catalog.data ?? [];
  const selected = currentTasks.find((task) => task.id === selection);
  const keyword = search.trim().toLowerCase();
  const tasks = currentTasks.filter(
    (task) =>
      (filter === 'all' || scheduleStatus(task) === filter) &&
      (!keyword ||
        [task.title, task.prompt, task.session?.title, task.session?.sessionId].some((value) =>
          value?.toLowerCase().includes(keyword),
        )),
  );
  const endedCount = currentTasks.filter(
    (task) => scheduleStatus(task) === 'ended' && !task.running,
  ).length;
  const showRecommendations =
    catalog.isSuccess &&
    !keyword &&
    tasks.length === 0 &&
    (filter === 'enabled' || filter === 'all');
  const startChat = useMutation({
    mutationFn: async (request: string) => {
      const chat = await agentClient['create-session']({ projectId: null });
      if (!chat.sessionId) throw new Error('会话创建失败');
      useSessions.getState().putChat(chat.sessionId, chat);
      const drafts = useChatDrafts.getState();
      const prompt = drafts.drafts[chat.sessionId]?.prompt;
      drafts.update(chat.sessionId, { prompt: [prompt, request].filter(Boolean).join('\n') });
      navigate({ page: 'chat', projectId: null, sessionId: chat.sessionId });
    },
    onError: (error) =>
      showToast({ variant: 'error', title: '无法打开对话', description: errorMessage(error) }),
  });
  const clear = useMutation({
    mutationFn: () => scheduleClient.clearEnded(),
    onSuccess: (count) => {
      setConfirmClear(false);
      showToast({ variant: 'success', title: `已清除 ${count} 项任务` });
      void queryClient.invalidateQueries({ queryKey: scheduleListQuery.queryKey });
    },
  });
  const closePane = () => setSelection((current) => (current === selection ? undefined : current));
  return (
    <div className="@container flex min-h-0 min-w-0 flex-1 bg-page text-ink">
      <div
        className={cn(
          'min-h-0 min-w-0 flex-1 flex-col overflow-y-auto',
          selected ? 'hidden @4xl:flex' : 'flex',
        )}
        onScroll={(event) => setScrolled(event.currentTarget.scrollTop > 0)}
      >
        <div className="@container mx-auto grid w-full max-w-library content-start gap-2 px-app pb-8">
          <div
            className={cn(
              'sticky -top-6 z-sticky -mx-app grid gap-4 border-b bg-page px-app pt-10 pb-4 transition-colors duration-base',
              scrolled ? 'border-line' : 'border-transparent',
            )}
          >
            <header className="flex flex-wrap items-center justify-between gap-app-gap">
              <h1 className="min-w-0 truncate text-ui-large-title font-normal">自动化任务</h1>
              <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
                <div className="relative min-w-0 flex-1 sm:w-library-search sm:flex-none">
                  <SearchInput
                    className={cn(search && '[&_input]:pr-10')}
                    aria-label="搜索任务"
                    placeholder="搜索自动化任务"
                    value={search}
                    onChange={(event) => setSearch(event.currentTarget.value)}
                  />
                  {search && (
                    <IconButton
                      className="absolute inset-y-0 right-1 my-auto"
                      aria-label="清除搜索"
                      size="sm"
                      onClick={() => setSearch('')}
                    >
                      <XMarkIcon />
                    </IconButton>
                  )}
                </div>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <IconButton aria-label="创建方式" title="创建方式" size="sm">
                      <ChevronDownIcon />
                    </IconButton>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem
                      disabled={startChat.isPending}
                      onSelect={() => startChat.mutate(defaultPrompt)}
                    >
                      <ChatBubbleLeftIcon />
                      在对话中创建
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => setCreating(true)}>
                      <PencilSquareIcon />
                      手动创建
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                <Button variant="accent" onClick={() => setCreating(true)}>
                  <PlusIcon />
                  新建任务
                </Button>
              </div>
            </header>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <SegmentedControl
                className="max-w-full [&_button]:font-normal"
                options={filters}
                labels={filterLabels}
                value={filter}
                onChange={setFilter}
                aria-label="任务状态"
              />
              {endedCount > 0 && filter !== 'enabled' && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <IconButton aria-label="更多列表操作" title="更多列表操作" size="sm">
                      <EllipsisHorizontalIcon />
                    </IconButton>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem
                      onSelect={() => {
                        clear.reset();
                        setConfirmClear(true);
                      }}
                    >
                      <TrashIcon />
                      清除已结束任务
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          </div>
          {catalog.isPending && (
            <div className="grid gap-2" role="status" aria-label="正在读取任务">
              {[0, 1, 2].map((row) => (
                <Skeleton key={row} className="h-row-comfy w-full rounded-card" />
              ))}
            </div>
          )}
          {catalog.isError && (
            <Card>
              <EmptyState
                title="无法读取任务"
                description={errorMessage(catalog.error)}
                action={
                  <Button variant="secondary" onClick={() => void catalog.refetch()}>
                    重试
                  </Button>
                }
              />
            </Card>
          )}
          {catalog.isSuccess && tasks.length === 0 && (
            <Card>
              <EmptyState
                className="min-h-40"
                icon={ClockIcon}
                title={
                  keyword
                    ? '没有匹配的任务'
                    : currentTasks.length === 0 || filter === 'all'
                      ? '暂无自动化任务'
                      : `暂无${filterLabels[filter]}任务`
                }
                description={
                  keyword
                    ? '试试其他名称或指令。'
                    : showRecommendations
                      ? '设置运行时间和指令，让 Agent 按计划开始。'
                      : undefined
                }
                action={
                  keyword ? (
                    <Button variant="secondary" onClick={() => setSearch('')}>
                      清除搜索
                    </Button>
                  ) : !showRecommendations ? (
                    <Button variant="secondary" onClick={() => setFilter('all')}>
                      查看全部
                    </Button>
                  ) : undefined
                }
              />
            </Card>
          )}
          {showRecommendations && (
            <ScheduleRecommendations
              disabled={startChat.isPending}
              onChoose={(prompt) => startChat.mutate(prompt)}
            />
          )}
          {tasks.length > 0 && (
            <ul aria-label="自动化任务列表" className="grid gap-2">
              {tasks.map((task) => (
                <ScheduleRow
                  key={task.id}
                  task={task}
                  now={now}
                  selected={selected?.id === task.id}
                  onOpen={() => setSelection(task.id)}
                />
              ))}
            </ul>
          )}
        </div>
      </div>
      {selected && (
        <ScheduleTaskPane key={selection} task={selected} navigate={navigate} onClose={closePane} />
      )}
      {creating && (
        <Dialog open onOpenChange={setCreating}>
          <DialogContent
            size="xl"
            aria-describedby={undefined}
            className="flex min-h-0 flex-col overflow-hidden p-0"
          >
            <div className="shrink-0 border-b border-line px-card-ui pt-card-ui pb-3">
              <DialogHeader>
                <DialogTitle>新建自动化任务</DialogTitle>
                <DialogClose />
              </DialogHeader>
            </div>
            <div className="flex min-h-0 flex-col px-card-ui pt-4">
              <ScheduleEditor
                locked={false}
                onCancel={() => setCreating(false)}
                onSaved={(task) => {
                  setCreating(false);
                  setSelection(task.id);
                  setFilter('enabled');
                  setSearch('');
                }}
              />
            </div>
          </DialogContent>
        </Dialog>
      )}
      <ConfirmDialog
        open={confirmClear}
        onOpenChange={setConfirmClear}
        title={`清除 ${endedCount} 项已结束任务`}
        description="将删除这些任务及其运行记录，相关对话会保留。"
        confirmLabel="清除任务"
        destructive
        busy={clear.isPending}
        error={clear.error ? errorMessage(clear.error) : null}
        onConfirm={() => {
          for (const task of currentTasks)
            if (scheduleStatus(task) === 'ended' && !task.running)
              useScheduleDrafts.getState().clear(task.id);
          clear.mutate();
        }}
      />
    </div>
  );
}

export function SchedulePage({
  target,
  navigate,
}: {
  target: NavTargets['schedule'];
  navigate: Navigate;
}) {
  return (
    <ScheduleCatalog
      key={target.taskId ?? 'catalog'}
      initialTaskId={target.taskId}
      navigate={navigate}
    />
  );
}
