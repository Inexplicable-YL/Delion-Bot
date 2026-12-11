import { expect, it } from 'vitest';
import type { ScheduleTask } from '../../../../src/modules/schedule/contract';
import {
  formatScheduleDate,
  localDateTime,
  localTimeZone,
  scheduleRunLabel,
  scheduleStateLabel,
  scheduleStatus,
  sortTasks,
} from '../../../../src/modules/schedule/view/schedule-format';

const task = (overrides: Partial<ScheduleTask> = {}): ScheduleTask => ({
  id: '11111111-1111-4111-8111-111111111111',
  revision: 0,
  enabled: true,
  nextAt: '2026-12-10T01:00:00.000Z',
  session: null,
  lastDelivery: null,
  running: false,
  updatedAt: '2026-12-10T00:00:00.000Z',
  title: '任务',
  prompt: '提示',
  timing: {
    frequency: 'daily',
    start: '2026-12-10T09:00',
    timeZone: localTimeZone,
    interval: 1,
    weekdays: [],
    monthDay: 1,
  },
  target: { kind: 'reused', projectId: null },
  color: 'slate',
  permission: null,
  ...overrides,
});

it('按下次运行、更新时间和名称排序，默认保持原顺序', () => {
  const later = task({ title: 'B 2', nextAt: null, updatedAt: '2026-12-11T00:00:00.000Z' });
  const earlier = task({ title: 'B 10', nextAt: '2026-12-10T00:00:00.000Z' });
  const tasks = [later, earlier];
  expect(sortTasks(tasks, 'default')).toBe(tasks);
  expect(sortTasks(tasks, 'next').map(({ title }) => title)).toEqual(['B 10', 'B 2']);
  expect(sortTasks(tasks, 'updated').map(({ title }) => title)).toEqual(['B 2', 'B 10']);
  expect(sortTasks(tasks, 'name').map(({ title }) => title)).toEqual(['B 2', 'B 10']);
});

it('运行状态优先显示进行中的投递', () => {
  const pending = task({
    running: true,
    lastDelivery: {
      id: '22222222-2222-4222-8222-222222222222',
      scheduledAt: '2026-12-10T00:00:00.000Z',
      startedAt: '2026-12-10T00:00:00.000Z',
      deliveredAt: null,
      status: 'pending',
      source: 'scheduled',
      session: null,
      error: null,
    },
  });
  expect(scheduleStateLabel(pending)).toBe('等待投递');
  expect(scheduleRunLabel(pending)).toBe('等待投递');
  expect(scheduleStateLabel(task({ running: true }))).toBe('执行中');
  expect(scheduleStateLabel(task())).toBe('已启用');
  expect(scheduleStateLabel(task({ nextAt: null }))).toBe('已结束');
  expect(scheduleStateLabel(task({ nextAt: null, enabled: false }))).toBe('已暂停');
  expect(scheduleRunLabel(task())).toBe(formatScheduleDate('2026-12-10T01:00:00.000Z'));
  expect(scheduleRunLabel(task({ nextAt: null }))).toBe('已结束');
  expect(scheduleRunLabel(task({ nextAt: null, enabled: false }))).toBe('已暂停');
  expect(scheduleStatus(task())).toBe('enabled');
  expect(scheduleStatus(task({ nextAt: null }))).toBe('ended');
  expect(scheduleStatus(task({ nextAt: null, enabled: false }))).toBe('paused');
});

it('按指定时区生成本地日期时间', () => {
  expect(localDateTime(new Date('2026-01-05T09:30:00Z'), 'UTC')).toBe('2026-01-05T09:30');
});
