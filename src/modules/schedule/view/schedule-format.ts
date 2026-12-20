import { getLocale, intlDateTimeFormat, t as i18nT } from '../../../core/protocol/i18n';
import type { PermissionMode } from '../../../core/protocol/agent';
import type { ScheduleTask, ScheduleTiming } from '../contract';

export const frequencyLabels = {
  once: 'schedule.only_once',
  minutes: 'schedule.every_n_minutes',
  hours: 'schedule.every_n_hours',
  daily: 'schedule.every_day',
  weekdays: 'schedule.working_day',
  weekly: 'schedule.weekly',
  monthly: 'schedule.monthly',
  custom: 'schedule.custom_rules',
} satisfies Record<ScheduleTiming['frequency'], string>;

export const weekdayLabels = {
  MO: 'schedule.one',
  TU: 'schedule.two',
  WE: 'schedule.three',
  TH: 'schedule.four',
  FR: 'schedule.five',
  SA: 'schedule.six',
  SU: 'schedule.day_2',
};
export const targetLabels = {
  existing: 'schedule.already_have_a_conversation',
  reused: 'schedule.reuse_the_same_conversation',
  new: 'schedule.each_new_conversation',
};
export const permissionLabels = {
  plan: 'schedule.planning_mode',
  approval: 'schedule.request_approval',
  'auto-approval': 'schedule.automatic_approval',
  full: 'schedule.full_access',
} satisfies Record<PermissionMode, string>;
export const taskStatusLabels = {
  enabled: 'schedule.active',
  paused: 'schedule.suspended',
  ended: 'schedule.ended',
};

export const scheduleSorts = ['default', 'next', 'updated', 'name'] as const;
export type ScheduleSort = (typeof scheduleSorts)[number];

export const scheduleSortLabels: Record<ScheduleSort, string> = {
  default: 'schedule.default',
  next: 'schedule.next_run',
  updated: 'schedule.latest_updates',
  name: 'schedule.name',
};
export const deliveryStatusLabels = {
  pending: 'schedule.waiting_for_delivery',
  delivered: 'schedule.delivered',
  failed: 'schedule.delivery_failed',
};

export function scheduleStatus(task: ScheduleTask) {
  return task.nextAt ? 'enabled' : task.enabled ? 'ended' : 'paused';
}

const dateOptions: Intl.DateTimeFormatOptions = {
  dateStyle: 'medium',
  timeStyle: 'short',
  hourCycle: 'h23',
};

export const formatScheduleDate = (date: string) =>
  intlDateTimeFormat(dateOptions).format(new Date(date));

export function scheduleStateLabel(task: ScheduleTask) {
  if (task.running)
    return task.lastDelivery?.status === 'pending'
      ? i18nT('schedule.waiting_for_delivery')
      : i18nT('schedule.executing');
  return i18nT(taskStatusLabels[scheduleStatus(task)]);
}

export function scheduleRunLabel(task: ScheduleTask) {
  if (task.running) return scheduleStateLabel(task);
  if (task.nextAt) return formatScheduleDate(task.nextAt);
  return task.enabled ? i18nT('schedule.ended') : i18nT('schedule.suspended');
}

export function sortTasks(tasks: ScheduleTask[], sort: ScheduleSort) {
  const byTitle = (a: ScheduleTask, b: ScheduleTask) =>
    a.title.localeCompare(b.title, getLocale(), { numeric: true });
  const compare: Record<
    Exclude<ScheduleSort, 'default'>,
    (a: ScheduleTask, b: ScheduleTask) => number
  > = {
    next: (a, b) => (a.nextAt ?? 'z').localeCompare(b.nextAt ?? 'z') || byTitle(a, b),
    updated: (a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '') || byTitle(a, b),
    name: byTitle,
  };
  return sort === 'default' ? tasks : tasks.toSorted(compare[sort]);
}

export const localTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

export function localDateTime(date: Date, timeZone = localTimeZone) {
  const format = new Intl.DateTimeFormat('sv-SE', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone,
  });
  return format.format(date).replace(' ', 'T');
}
