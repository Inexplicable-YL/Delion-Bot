import { t as i18nT } from '../../../core/protocol/i18n';
import { useState } from 'react';
import { PlusIcon } from '@heroicons/react/24/outline';
import { CountBadge } from '../../../ui/CountBadge';
import { IconButton } from '../../../ui/IconButton';
import { Popover, PopoverContent, PopoverTrigger } from '../../../ui/Popover';
import { cn } from '../../../ui/cn';
import type { ScheduleTask } from '../contract';
import { scheduleColorStyle } from './schedule-color';
import { scheduleStatus, taskStatusLabels, type ScheduleSort } from './schedule-format';
import {
  dateKey,
  formatMonthDay,
  formatRunTime,
  groupRunsByDay,
  monthGridDays,
  runRangeLabel,
  sortDayRuns,
  weekDays,
  type DayRun,
  type ScheduleRun,
} from './schedule-calendar';

function RunChip({ run, onOpen }: { run: DayRun; onOpen: (task: ScheduleTask) => void }) {
  const spread = run.firstAt !== run.lastAt;
  const status = scheduleStatus(run.task);
  const label = i18nT(taskStatusLabels[status]);
  return (
    <button
      type="button"
      aria-label={i18nT('schedule.open', {
        value0: run.task.title,
        value1: runRangeLabel(run),
        value2: label,
      })}
      className={cn(
        'flex min-h-control-xs w-full min-w-0 items-center gap-1.5 rounded-control px-2 text-left text-ui-caption hover:brightness-95 touch:min-h-control-lg',
        status === 'paused' &&
          'border border-dashed border-line-strong bg-surface text-ink-2 in-data-wallpaper:bg-field',
        status === 'ended' && 'opacity-60',
      )}
      onClick={() => onOpen(run.task)}
      style={status === 'paused' ? undefined : scheduleColorStyle(run.task.color)}
      title={`${run.task.title} · ${label}`}
    >
      <span className="shrink-0 tabular-nums">{formatRunTime(run.firstAt)}</span>
      {spread && <span className="shrink-0">{i18nT('schedule.from')}</span>}
      <span className={cn('truncate', status === 'ended' && 'line-through')}>{run.task.title}</span>
    </button>
  );
}

function DayEntries({
  date,
  runs,
  compact = false,
  onOpen,
}: {
  date: Date;
  runs: readonly DayRun[];
  compact?: boolean;
  onOpen: (task: ScheduleTask) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label={i18nT('schedule.view_items_run', {
          value0: formatMonthDay(date),
          value1: runs.length,
        })}
        className={cn(
          'flex min-h-control-xs items-center rounded-control text-ui-caption text-ink-2 hover:bg-hover touch:min-h-control-lg',
          compact ? 'justify-center @md:hidden' : 'hidden px-2 @md:flex',
        )}
      >
        {compact ? (
          <CountBadge count={runs.length} />
        ) : (
          i18nT('schedule.more_items', { value0: runs.length - 2 })
        )}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64">
        <p className="px-2.5 py-2 text-ui-headline">{formatMonthDay(date)}</p>
        <ul className="grid max-h-64 gap-1 overflow-y-auto p-1">
          {runs.map((run) => (
            <li key={run.id}>
              <button
                type="button"
                className="grid w-full min-w-0 gap-0.5 rounded-control px-2 py-1.5 text-left transition-colors duration-base hover:bg-hover"
                onClick={() => {
                  setOpen(false);
                  onOpen(run.task);
                }}
              >
                <span className="truncate text-ui-body text-ink">{run.task.title}</span>
                <span className="text-ui-caption text-ink-2 tabular-nums">
                  {runRangeLabel(run)} · {i18nT(taskStatusLabels[scheduleStatus(run.task)])}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

export function ScheduleCalendar({
  runs,
  tasks,
  month,
  sort,
  onOpenTask,
  onCreate,
}: {
  runs: readonly ScheduleRun[];
  tasks: readonly ScheduleTask[];
  month: Date;
  sort: ScheduleSort;
  onOpenTask: (task: ScheduleTask) => void;
  onCreate: (date: Date) => void;
}) {
  const grouped = groupRunsByDay(runs, tasks);
  const days = monthGridDays(month);
  const todayKey = dateKey(new Date());

  return (
    <div className="@container">
      <div className="grid grid-cols-7 border-b border-line bg-page/50 in-data-wallpaper:bg-field">
        {weekDays.map((day) => (
          <div className="py-2 text-center text-ui-subhead text-ink-2" key={day}>
            {i18nT(day)}
          </div>
        ))}
      </div>
      <div className="grid grid-cols-7 overflow-hidden rounded-b-card">
        {days.map((date) => {
          const key = dateKey(date);
          const dayRuns = sortDayRuns(grouped.get(key) ?? [], sort);
          const currentMonth = date.getMonth() === month.getMonth();
          const today = key === todayKey;
          return (
            <div
              className={cn(
                'group relative flex min-h-calendar-day-compact min-w-0 flex-col border-b border-e border-line p-1 text-left @md:min-h-calendar-day @md:p-2 [&:nth-child(7n)]:border-e-0 [&:nth-last-child(-n+7)]:border-b-0',
                !currentMonth && 'bg-page/60 text-ink-2 in-data-wallpaper:bg-field',
              )}
              key={key}
            >
              <time
                aria-current={today ? 'date' : undefined}
                className={cn(
                  'grid size-6 shrink-0 place-items-center self-center rounded-pill text-ui-subhead tabular-nums @md:self-start',
                  today && 'bg-accent-tint text-accent-ink',
                )}
                dateTime={key}
                title={formatMonthDay(date)}
              >
                {date.getDate()}
              </time>
              {key >= todayKey && (
                <IconButton
                  aria-label={i18nT('schedule.create_task_at', {
                    value0: formatMonthDay(date),
                  })}
                  className="absolute top-1 right-1 opacity-0 transition-opacity duration-base group-hover:opacity-100 focus-visible:opacity-100 @md:top-2 @md:right-2"
                  onClick={() => onCreate(date)}
                  size="sm"
                  title={i18nT('schedule.create_task_at', {
                    value0: formatMonthDay(date),
                  })}
                >
                  <PlusIcon />
                </IconButton>
              )}
              {dayRuns.length > 0 && (
                <>
                  <DayEntries compact date={date} runs={dayRuns} onOpen={onOpenTask} />
                  <div className="mt-1 hidden min-w-0 gap-1 @md:grid">
                    {dayRuns.slice(0, 2).map((run) => (
                      <RunChip key={run.id} run={run} onOpen={onOpenTask} />
                    ))}
                    {dayRuns.length > 2 && (
                      <DayEntries date={date} runs={dayRuns} onOpen={onOpenTask} />
                    )}
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
