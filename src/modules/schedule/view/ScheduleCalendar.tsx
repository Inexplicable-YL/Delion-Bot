import { useState } from 'react';
import { CountBadge } from '../../../ui/CountBadge';
import { Popover, PopoverContent, PopoverTrigger } from '../../../ui/Popover';
import { cn } from '../../../ui/cn';
import type { ScheduleTask } from '../contract';
import { scheduleColorStyle } from './schedule-color';
import {
  dateKey,
  formatMonthDay,
  formatRunTime,
  groupRunsByDay,
  monthGridDays,
  runRangeLabel,
  weekDays,
  type DayRun,
  type ScheduleRun,
} from './schedule-calendar';

function RunChip({ run, onOpen }: { run: DayRun; onOpen: (task: ScheduleTask) => void }) {
  const spread = run.firstAt !== run.lastAt;
  return (
    <button
      type="button"
      aria-label={`打开 ${run.task.title}，${runRangeLabel(run)}`}
      className="flex min-h-control-xs w-full min-w-0 items-center gap-1.5 rounded-control px-2 text-left text-ui-caption hover:brightness-95 touch:min-h-control-lg"
      onClick={() => onOpen(run.task)}
      style={scheduleColorStyle(run.task.color)}
      title={run.task.title}
    >
      <span className="shrink-0 tabular-nums">{formatRunTime(run.firstAt)}</span>
      {spread && <span className="shrink-0">起</span>}
      <span className="truncate">{run.task.title}</span>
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
        aria-label={`${formatMonthDay(date)}，查看 ${runs.length} 项运行`}
        className={cn(
          'flex min-h-control-xs items-center rounded-control text-ui-caption text-ink-2 hover:bg-hover touch:min-h-control-lg',
          compact ? 'justify-center @md:hidden' : 'hidden px-2 @md:flex',
        )}
      >
        {compact ? <CountBadge count={runs.length} /> : `另有 ${runs.length - 2} 项`}
      </PopoverTrigger>
      <PopoverContent align="center" className="w-64">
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
                  {runRangeLabel(run)}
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
  onOpenTask,
}: {
  runs: readonly ScheduleRun[];
  tasks: readonly ScheduleTask[];
  month: Date;
  onOpenTask: (task: ScheduleTask) => void;
}) {
  const grouped = groupRunsByDay(runs, tasks);
  const days = monthGridDays(month);
  const todayKey = dateKey(new Date());

  return (
    <div className="@container">
      <div className="grid grid-cols-7 border-b border-line bg-page/50">
        {weekDays.map((day) => (
          <div className="py-2 text-center text-ui-subhead text-ink-2" key={day}>
            {day}
          </div>
        ))}
      </div>
      <div className="grid grid-cols-7 overflow-hidden rounded-b-card">
        {days.map((date) => {
          const key = dateKey(date);
          const dayRuns = grouped.get(key) ?? [];
          const currentMonth = date.getMonth() === month.getMonth();
          const today = key === todayKey;
          return (
            <div
              className={cn(
                'flex min-h-calendar-day-compact min-w-0 flex-col border-b border-e border-line p-1 text-left @md:min-h-calendar-day @md:p-2 [&:nth-child(7n)]:border-e-0 [&:nth-last-child(-n+7)]:border-b-0',
                !currentMonth && 'bg-page/60 text-ink-2',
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
