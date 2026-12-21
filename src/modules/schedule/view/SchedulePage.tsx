import { t as i18nT } from '../../../core/protocol/i18n';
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
const filterLabels = { all: 'schedule.all', ...taskStatusLabels };
const layouts = ['list', 'calendar'] as const;
const defaultPrompt = 'schedule.please_help_me_create';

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
        <Button
          aria-label={i18nT('schedule.sort_by', { value0: i18nT(scheduleSortLabels[value]) })}
          size="sm"
          variant="ghost"
        >
          <ArrowsUpDownIcon />
          {i18nT(scheduleSortLabels[value])}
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
              {i18nT(scheduleSortLabels[option])}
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
          {i18nT(frequencyLabels[task.timing.frequency])}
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
  const showRecommendations = useSchedulePreferences((state) => state.recommendations);
  const showGettingStarted =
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
      if (!chat.sessionId) throw new Error(i18nT('schedule.couldn_t_create_chat'));
      useSessions.getState().putChat(chat.sessionId, chat);
      const drafts = useChatDrafts.getState();
      const prompt = drafts.drafts[chat.sessionId]?.prompt;
      drafts.update(chat.sessionId, { prompt: [prompt, request].filter(Boolean).join('\n') });
      navigate({ page: 'chat', projectId: null, sessionId: chat.sessionId });
    },
    onError: (error) =>
      showToast({
        variant: 'error',
        title: i18nT('schedule.can_t_open_conversation'),
        description: errorMessage(error),
      }),
  });
  const clear = useMutation({
    mutationFn: () => scheduleClient.clearEnded(),
    onSuccess: (count) => {
      setConfirmClear(false);
      showToast({
        variant: 'success',
        title: i18nT('schedule.tasks_cleared', { value0: count }),
      });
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
            <h1 className="min-w-0 truncate text-ui-large-title font-normal">
              {i18nT('schedule.automate_tasks')}
            </h1>
            <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
              <SearchInput
                aria-label={i18nT('schedule.search_tasks')}
                className="flex-1 sm:w-library-search sm:flex-none"
                onChange={(event) => setSearch(event.currentTarget.value)}
                placeholder={i18nT('schedule.search_automation_tasks')}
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
                  {i18nT('schedule.create_new_task')}
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      aria-label={i18nT('schedule.choose_how_to_create')}
                      className="rounded-l-none border-l border-on-accent/25 px-2 active:scale-100"
                      title={i18nT('schedule.choose_how_to_create')}
                      variant="accent"
                    >
                      <ChevronDownIcon />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem
                      disabled={startChat.isPending}
                      onSelect={() => startChat.mutate(i18nT(defaultPrompt))}
                    >
                      <ChatBubbleLeftIcon />
                      {i18nT('schedule.created_in_conversation')}
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => openCreate()}>
                      <PencilSquareIcon />
                      {i18nT('schedule.create_manually')}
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
              labels={{
                enabled: i18nT(filterLabels.enabled),
                paused: i18nT(filterLabels.paused),
                ended: i18nT(filterLabels.ended),
                all: i18nT(filterLabels.all),
              }}
              value={filter}
              onChange={setFilter}
              aria-label={i18nT('schedule.task_status')}
            />
            <div className="ml-auto flex items-center gap-1">
              {endedCount > 0 && filter !== 'enabled' && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <IconButton
                      aria-label={i18nT('schedule.more_list_operations')}
                      title={i18nT('schedule.more_list_operations')}
                      size="sm"
                    >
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
                      {i18nT('schedule.clear_completed_tasks')}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
              <SortMenu
                value={sort}
                onChange={(next) => useSchedulePreferences.setState({ sort: next })}
              />
              <SegmentedControl
                aria-label={i18nT('schedule.task_view')}
                compact
                icons={{ list: ListBulletIcon, calendar: CalendarDaysIcon }}
                labels={{ list: i18nT('schedule.list'), calendar: i18nT('schedule.calendar') }}
                onChange={(next) => useSchedulePreferences.setState({ layout: next })}
                options={layouts}
                value={layout}
              />
            </div>
          </div>
        </div>
        {catalog.isPending && (
          <div className="grid gap-2" role="status" aria-label={i18nT('schedule.reading_task')}>
            {[0, 1, 2].map((row) => (
              <Skeleton key={row} className="h-row-comfy w-full rounded-card" />
            ))}
          </div>
        )}
        {catalog.isError && (
          <EmptyState
            title={i18nT('schedule.unable_to_read_task')}
            description={errorMessage(catalog.error)}
            action={
              <Button variant="secondary" onClick={() => void catalog.refetch()}>
                {i18nT('schedule.retry')}
              </Button>
            }
          />
        )}
        {catalog.isSuccess && layout === 'calendar' && (
          <Card className="overflow-visible in-data-wallpaper:wallpaper-panel" asChild>
            <section aria-labelledby="schedule-calendar-month">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-card-ui py-2">
                <h2 className="text-ui-title-2 tabular-nums" id="schedule-calendar-month">
                  {monthLabel(month)}
                </h2>
                <div
                  aria-label={i18nT('schedule.switch_month')}
                  className="flex items-center gap-1"
                  role="group"
                >
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setMonth(startOfDay(new Date()))}
                  >
                    {i18nT('schedule.today')}
                  </Button>
                  <IconButton
                    aria-label={i18nT('schedule.last_month')}
                    title={i18nT('schedule.last_month')}
                    onClick={() => stepMonth(-1)}
                  >
                    <ChevronLeftIcon />
                  </IconButton>
                  <IconButton
                    aria-label={i18nT('schedule.next_month')}
                    title={i18nT('schedule.next_month')}
                    onClick={() => stepMonth(1)}
                  >
                    <ChevronRightIcon />
                  </IconButton>
                </div>
              </div>
              {runs.isError ? (
                <EmptyState
                  title={i18nT('schedule.unable_to_read_runtime')}
                  description={errorMessage(runs.error)}
                  action={
                    <Button variant="secondary" onClick={() => void runs.refetch()}>
                      {i18nT('schedule.retry')}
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
                  ? i18nT('schedule.no_matching_tasks')
                  : currentTasks.length === 0 || filter === 'all'
                    ? i18nT('schedule.there_are_currently_no')
                    : i18nT('schedule.there_are_no_tasks', {
                        value0: i18nT(filterLabels[filter]),
                      })
              }
              description={
                keyword
                  ? i18nT('schedule.try_another_name_or')
                  : showGettingStarted
                    ? i18nT('schedule.set_the_runtime_and')
                    : undefined
              }
              action={
                keyword ? (
                  <Button variant="secondary" onClick={() => setSearch('')}>
                    {i18nT('schedule.clear_search')}
                  </Button>
                ) : !showGettingStarted ? (
                  <Button variant="secondary" onClick={() => setFilter('all')}>
                    {i18nT('schedule.view_all')}
                  </Button>
                ) : undefined
              }
            />
            {showGettingStarted && showRecommendations && (
              <ScheduleRecommendations
                disabled={startChat.isPending}
                onChoose={(prompt) => startChat.mutate(prompt)}
              />
            )}
          </>
        )}
        {catalog.isSuccess && layout === 'list' && tasks.length > 0 && (
          <div className="overflow-hidden rounded-card bg-surface shadow-card in-data-wallpaper:wallpaper-panel">
            <ul aria-label={i18nT('schedule.automation_task_list')}>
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
        title={i18nT('schedule.clear_ended_tasks', {
          value0: endedCount,
        })}
        description={i18nT('schedule.these_tasks_and_their')}
        confirmLabel={i18nT('schedule.clear_task')}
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
