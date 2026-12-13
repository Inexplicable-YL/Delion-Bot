import { useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowsUpDownIcon,
  CalendarDaysIcon,
  ChatBubbleLeftIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  EllipsisHorizontalIcon,
  ListBulletIcon,
  PencilSquareIcon,
  PlusIcon,
  TrashIcon,
} from '@heroicons/react/24/outline';
import type { Navigate, NavTargets } from '../../../app/module';
import { errorMessage } from '../../../core/protocol/contract';
import { Button } from '../../../ui/Button';
import { Card } from '../../../ui/Card';
import { cn } from '../../../ui/cn';
import { ConfirmDialog } from '../../../ui/Dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '../../../ui/DropdownMenu';
import { EmptyState } from '../../../ui/EmptyState';
import { IconButton } from '../../../ui/IconButton';
import { SearchInput } from '../../../ui/SearchInput';
import { SegmentedControl } from '../../../ui/SegmentedControl';
import { Skeleton } from '../../../ui/Skeleton';
import { showToast } from '../../../ui/Toast';
import { agentClient, useChatDrafts, useSessions } from '../../chat/view';
import type { ScheduleTask } from '../contract';
import { scheduleClient, scheduleListQuery } from './client';
import { scheduleDraft, useScheduleDrafts } from './drafts';
import { useSchedulePreferences } from './preferences';
import { ScheduleCalendar } from './ScheduleCalendar';
import { addDays, dateKey, monthGridDays, monthLabel, startOfDay } from './schedule-calendar';
import { scheduleColorStyle } from './schedule-color';
import {
  frequencyLabels,
  scheduleRunLabel,
  scheduleSortLabels,
  scheduleSorts,
  scheduleStatus,
  sortTasks,
  taskStatusLabels,
  type ScheduleSort,
} from './schedule-format';
import { ScheduleRecommendations } from './ScheduleRecommendations';
import { ScheduleTaskDialog } from './ScheduleTaskDialog';

const filters = ['enabled', 'paused', 'ended', 'all'] as const;
const filterLabels = { all: '全部', ...taskStatusLabels };
const layouts = ['list', 'calendar'] as const;
const defaultPrompt = '请帮我创建一个自动化任务。先确认要执行什么、运行时间和发送到哪个对话。';

function SortMenu({
  value,
  onChange,
}: {
  value: ScheduleSort;
  onChange: (value: ScheduleSort) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button aria-label={`排序：${scheduleSortLabels[value]}`} size="sm" variant="ghost">
          <ArrowsUpDownIcon />
          {scheduleSortLabels[value]}
          <ChevronDownIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup
          onValueChange={(next) => onChange(next as ScheduleSort)}
          value={value}
        >
          {scheduleSorts.map((option) => (
            <DropdownMenuRadioItem key={option} value={option}>
              {scheduleSortLabels[option]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ScheduleRow({ task, onOpen }: { task: ScheduleTask; onOpen: () => void }) {
  return (
    <li className="border-b border-line last:border-0">
      <button
        className="flex min-h-row-comfy w-full items-center gap-3 px-3 py-3 text-left transition-colors duration-base hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-ink"
        onClick={onOpen}
        title={task.title}
        type="button"
      >
        <span
          className="flex size-control-md shrink-0 items-center justify-center rounded-chip"
          style={scheduleColorStyle(task.color)}
        >
          <ClockIcon aria-hidden className="size-5" />
        </span>
        <span className="min-w-0 flex-1 truncate text-ui-body text-ink">{task.title}</span>
        <span className="w-64 shrink-0 truncate text-ui-body text-ink-2 tabular-nums">
          {scheduleRunLabel(task)}
        </span>
        <span className="hidden w-28 shrink-0 truncate text-ui-body text-ink-2 md:block">
          {frequencyLabels[task.timing.frequency]}
        </span>
      </button>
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
  const layout = useSchedulePreferences((state) => state.layout);
  const sort = useSchedulePreferences((state) => state.sort);
  const [filter, setFilter] = useState<(typeof filters)[number]>(initialTaskId ? 'all' : 'enabled');
  const [search, setSearch] = useState('');
  const [scrolled, setScrolled] = useState(false);
  const [openId, setOpenId] = useState(initialTaskId);
  const [creating, setCreating] = useState(false);
  const openCreate = (date?: Date) => {
    if (date) {
      const drafts = useScheduleDrafts.getState();
      const draft = drafts.entries.create?.draft ?? scheduleDraft();
      const day = dateKey(date);
      drafts.put('create', {
        draft: {
          ...draft,
          start: `${day}T${draft.start.slice(11)}`,
          monthDay: Number(day.slice(8, 10)),
        },
      });
    }
    setCreating(true);
  };
  const [confirmClear, setConfirmClear] = useState(false);
  const [month, setMonth] = useState(() => startOfDay(new Date()));
  const currentTasks = catalog.data ?? [];
  const openTask = currentTasks.find((task) => task.id === openId);
  const keyword = search.trim().toLowerCase();
  const matches = (task: ScheduleTask) =>
    !keyword ||
    [task.title, task.prompt, task.session?.title, task.session?.sessionId].some((value) =>
      value?.toLowerCase().includes(keyword),
    );
  const tasks = sortTasks(
    currentTasks.filter(
      (task) => matches(task) && (filter === 'all' || scheduleStatus(task) === filter),
    ),
    sort,
  );
  const endedCount = currentTasks.filter(
    (task) => scheduleStatus(task) === 'ended' && !task.running,
  ).length;
  const showRecommendations =
    catalog.isSuccess &&
    !keyword &&
    tasks.length === 0 &&
    (filter === 'enabled' || filter === 'all');
  const grid = monthGridDays(month);
  const range = {
    from: grid[0]!.toISOString(),
    to: addDays(grid[grid.length - 1]!, 1).toISOString(),
  };
  const runs = useQuery({
    queryKey: [...scheduleListQuery.queryKey, 'occurrences', range.from, range.to],
    queryFn: () => scheduleClient.occurrences(range),
    enabled: layout === 'calendar' && catalog.isSuccess,
    placeholderData: keepPreviousData,
  });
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
  const stepMonth = (amount: number) =>
    setMonth(new Date(month.getFullYear(), month.getMonth() + amount, 1));
  return (
    <div
      className="catalog-scroll min-h-0 flex-1 overflow-y-auto bg-page text-ink"
      data-scrolled={scrolled}
      onScroll={(event) => setScrolled(event.currentTarget.scrollTop > 0)}
    >
      <div className="@container mx-auto grid w-full max-w-library grid-cols-1 content-start gap-2 px-app pb-8">
        <div
          className={cn(
            'catalog-heading sticky -top-6 z-sticky -mx-app grid gap-4 border-b px-app pt-10 pb-4 transition-colors duration-base',
            scrolled
              ? 'border-line bg-page/90 backdrop-blur-(--toolbar-scroll-blur)'
              : 'border-transparent',
          )}
        >
          <header className="flex flex-wrap items-center justify-between gap-app-gap">
            <h1 className="min-w-0 truncate text-ui-large-title font-normal">自动化任务</h1>
            <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
              <SearchInput
                aria-label="搜索任务"
                className="flex-1 sm:w-library-search sm:flex-none"
                onChange={(event) => setSearch(event.currentTarget.value)}
                placeholder="搜索自动化任务"
                type="search"
                value={search}
              />
              <div className="flex shrink-0 items-center">
                <Button
                  className="rounded-r-none pr-2.5 active:scale-100"
                  onClick={() => openCreate()}
                  variant="accent"
                >
                  <PlusIcon />
                  新建任务
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      aria-label="选择创建方式"
                      className="rounded-l-none border-l border-on-accent/25 px-2 active:scale-100"
                      title="选择创建方式"
                      variant="accent"
                    >
                      <ChevronDownIcon />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem
                      disabled={startChat.isPending}
                      onSelect={() => startChat.mutate(defaultPrompt)}
                    >
                      <ChatBubbleLeftIcon />
                      在对话中创建
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => openCreate()}>
                      <PencilSquareIcon />
                      手动创建
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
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
            <div className="ml-auto flex items-center gap-1">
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
              <SortMenu
                value={sort}
                onChange={(next) => useSchedulePreferences.setState({ sort: next })}
              />
              <SegmentedControl
                aria-label="任务视图"
                compact
                icons={{ list: ListBulletIcon, calendar: CalendarDaysIcon }}
                labels={{ list: '列表', calendar: '日历' }}
                onChange={(next) => useSchedulePreferences.setState({ layout: next })}
                options={layouts}
                value={layout}
              />
            </div>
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
          <EmptyState
            title="无法读取任务"
            description={errorMessage(catalog.error)}
            action={
              <Button variant="secondary" onClick={() => void catalog.refetch()}>
                重试
              </Button>
            }
          />
        )}
        {catalog.isSuccess && layout === 'calendar' && (
          <Card className="overflow-visible in-data-wallpaper:bg-(--wallpaper-panel)" asChild>
            <section aria-labelledby="schedule-calendar-month">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-card-ui py-2">
                <h2 className="text-ui-title-2 tabular-nums" id="schedule-calendar-month">
                  {monthLabel(month)}
                </h2>
                <div aria-label="切换月份" className="flex items-center gap-1" role="group">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setMonth(startOfDay(new Date()))}
                  >
                    今天
                  </Button>
                  <IconButton aria-label="上个月" title="上个月" onClick={() => stepMonth(-1)}>
                    <ChevronLeftIcon />
                  </IconButton>
                  <IconButton aria-label="下个月" title="下个月" onClick={() => stepMonth(1)}>
                    <ChevronRightIcon />
                  </IconButton>
                </div>
              </div>
              {runs.isError ? (
                <EmptyState
                  title="无法读取运行时间"
                  description={errorMessage(runs.error)}
                  action={
                    <Button variant="secondary" onClick={() => void runs.refetch()}>
                      重试
                    </Button>
                  }
                />
              ) : (
                <ScheduleCalendar
                  runs={runs.data ?? []}
                  tasks={tasks}
                  month={month}
                  sort={sort}
                  onOpenTask={(task) => setOpenId(task.id)}
                  onCreate={openCreate}
                />
              )}
            </section>
          </Card>
        )}
        {catalog.isSuccess && layout === 'list' && tasks.length === 0 && (
          <>
            <EmptyState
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
            {showRecommendations && (
              <ScheduleRecommendations
                disabled={startChat.isPending}
                onChoose={(prompt) => startChat.mutate(prompt)}
              />
            )}
          </>
        )}
        {catalog.isSuccess && layout === 'list' && tasks.length > 0 && (
          <div className="overflow-hidden rounded-card bg-surface shadow-card in-data-wallpaper:bg-(--wallpaper-panel)">
            <ul aria-label="自动化任务列表">
              {tasks.map((task) => (
                <ScheduleRow key={task.id} task={task} onOpen={() => setOpenId(task.id)} />
              ))}
            </ul>
          </div>
        )}
      </div>
      {openTask && (
        <ScheduleTaskDialog
          key={openTask.id}
          task={openTask}
          navigate={navigate}
          onClose={() => setOpenId(undefined)}
        />
      )}
      {creating && (
        <ScheduleTaskDialog
          key="create"
          navigate={navigate}
          onClose={() => setCreating(false)}
          onSaved={() => {
            setFilter('enabled');
            setSearch('');
          }}
        />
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
