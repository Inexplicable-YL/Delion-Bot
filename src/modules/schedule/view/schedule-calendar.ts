import { getLocale, intlDateTimeFormat, t as i18nT } from '../../../core/protocol/i18n';
import type { ScheduleTask } from '../contract';
import { scheduleStatus, type ScheduleSort } from './schedule-format';

export const weekDays = [
  'schedule.monday',
  'schedule.tuesday',
  'schedule.wednesday',
  'schedule.thursday',
  'schedule.friday',
  'schedule.saturday',
  'schedule.sunday',
];

const dayMilliseconds = 86_400_000;

const timeOptions: Intl.DateTimeFormatOptions = {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
};

export interface ScheduleRun {
  id: string;
  firstAt: string;
  lastAt: string;
}

export interface DayRun extends ScheduleRun {
  task: ScheduleTask;
}

export function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function addDays(date: Date, amount: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + amount);
  return next;
}

function mondayOf(date: Date): Date {
  const day = date.getDay() || 7;
  return addDays(startOfDay(date), 1 - day);
}

export function dateKey(date: Date): string {
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, '0');
  const day = `${date.getDate()}`.padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function monthGridDays(month: Date): Date[] {
  const first = mondayOf(new Date(month.getFullYear(), month.getMonth(), 1));
  const nextMonth = mondayOf(new Date(month.getFullYear(), month.getMonth() + 1, 1));
  const count = Math.round((addDays(nextMonth, 7).getTime() - first.getTime()) / dayMilliseconds);
  return Array.from({ length: count }, (_, index) => addDays(first, index));
}

export function monthLabel(month: Date): string {
  return intlDateTimeFormat({ year: 'numeric', month: 'long' }).format(month);
}

export function formatMonthDay(date: Date): string {
  return i18nT('schedule.month_day', {
    value0: date.getMonth() + 1,
    value1: date.getDate(),
  });
}

export function formatRunTime(value: string): string {
  return intlDateTimeFormat(timeOptions).format(new Date(value));
}

export function runRangeLabel(run: ScheduleRun): string {
  const first = formatRunTime(run.firstAt);
  return run.firstAt === run.lastAt
    ? first
    : i18nT('schedule.to', { value0: first, value1: formatRunTime(run.lastAt) });
}

export function groupRunsByDay(
  runs: readonly ScheduleRun[],
  tasks: readonly ScheduleTask[],
): Map<string, DayRun[]> {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const grouped = new Map<string, DayRun[]>();
  for (const run of runs) {
    const task = byId.get(run.id);
    if (!task) continue;
    const key = dateKey(new Date(run.firstAt));
    const entry = { ...run, task };
    const current = grouped.get(key);
    if (current) current.push(entry);
    else grouped.set(key, [entry]);
  }
  return grouped;
}

const statusOrder = { enabled: 0, paused: 1, ended: 2 };

export function sortDayRuns(runs: readonly DayRun[], sort: ScheduleSort) {
  const byStatus = (a: DayRun, b: DayRun) =>
    statusOrder[scheduleStatus(a.task)] - statusOrder[scheduleStatus(b.task)];
  const byTime = (a: DayRun, b: DayRun) => a.firstAt.localeCompare(b.firstAt);
  const byTitle = (a: DayRun, b: DayRun) =>
    a.task.title.localeCompare(b.task.title, getLocale(), { numeric: true });
  const rest = (a: DayRun, b: DayRun) => byStatus(a, b) || byTime(a, b) || byTitle(a, b);
  const compare: Record<ScheduleSort, (a: DayRun, b: DayRun) => number> = {
    default: rest,
    next: (a, b) => byTime(a, b) || rest(a, b),
    updated: (a, b) => (b.task.updatedAt ?? '').localeCompare(a.task.updatedAt ?? '') || rest(a, b),
    name: (a, b) => byTitle(a, b) || rest(a, b),
  };
  return [...runs].sort(compare[sort]);
}
