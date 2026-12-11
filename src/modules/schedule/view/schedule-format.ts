import type { PermissionMode } from '../../../core/protocol/agent';
import type { ScheduleTask, ScheduleTiming } from '../contract';

export const frequencyLabels = {
  once: '仅一次',
  minutes: '每 N 分钟',
  hours: '每 N 小时',
  daily: '每天',
  weekdays: '工作日',
  weekly: '每周',
  monthly: '每月',
  custom: '自定义规则',
} satisfies Record<ScheduleTiming['frequency'], string>;

export const weekdayLabels = {
  MO: '一',
  TU: '二',
  WE: '三',
  TH: '四',
  FR: '五',
  SA: '六',
  SU: '日',
};
export const targetLabels = { existing: '已有对话', reused: '复用同一新对话', new: '每次新建对话' };
export const permissionLabels = {
  plan: '计划模式',
  approval: '请求批准',
  'auto-approval': '自动批准',
  full: '完全访问',
} satisfies Record<PermissionMode, string>;
export const taskStatusLabels = { enabled: '已启用', paused: '已暂停', ended: '已结束' };

export const scheduleSorts = ['default', 'next', 'updated', 'name'] as const;
export type ScheduleSort = (typeof scheduleSorts)[number];

export const scheduleSortLabels: Record<ScheduleSort, string> = {
  default: '默认',
  next: '下次运行',
  updated: '最近更新',
  name: '名称',
};
export const deliveryStatusLabels = {
  pending: '等待投递',
  delivered: '已送达',
  failed: '投递失败',
};

export function scheduleStatus(task: ScheduleTask) {
  return task.nextAt ? 'enabled' : task.enabled ? 'ended' : 'paused';
}

const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  dateStyle: 'medium',
  timeStyle: 'short',
  hourCycle: 'h23',
});

export const formatScheduleDate = (date: string) => dateFormat.format(new Date(date));

export function scheduleStateLabel(task: ScheduleTask) {
  if (task.running) return task.lastDelivery?.status === 'pending' ? '等待投递' : '执行中';
  return taskStatusLabels[scheduleStatus(task)];
}

export function scheduleRunLabel(task: ScheduleTask) {
  if (task.running) return scheduleStateLabel(task);
  if (task.nextAt) return formatScheduleDate(task.nextAt);
  return task.enabled ? '已结束' : '已暂停';
}

export function sortTasks(tasks: ScheduleTask[], sort: ScheduleSort) {
  const byTitle = (a: ScheduleTask, b: ScheduleTask) =>
    a.title.localeCompare(b.title, 'zh-CN', { numeric: true });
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

export function formatTiming(timing: ScheduleTiming) {
  if (timing.frequency === 'custom')
    return timing.timeZone ? `Cron · ${timing.timeZone}` : frequencyLabels.custom;
  const { start, timeZone, interval, weekdays, monthDay } = timing;
  const zone = timeZone === localTimeZone ? '' : ` · ${timeZone}`;
  const time = start.slice(11);
  switch (timing.frequency) {
    case 'once':
      return `${start.slice(0, 10)} ${time} · 仅一次${zone}`;
    case 'minutes':
      return `每 ${interval} 分钟`;
    case 'hours':
      return `每 ${interval} 小时`;
    case 'daily':
      return `${interval === 1 ? '每天' : `每 ${interval} 天`} ${time}${zone}`;
    case 'weekdays':
      return `${interval === 1 ? '周一至周五' : `每 ${interval} 周的周一至周五`} ${time}${zone}`;
    case 'weekly':
      return `${interval === 1 ? '每周' : `每 ${interval} 周`} ${weekdays.map((day) => weekdayLabels[day]).join('、')} ${time}${zone}`;
    case 'monthly':
      return `${interval === 1 ? '每月' : `每 ${interval} 个月`} ${monthDay} 日 ${time}${zone}`;
  }
}
