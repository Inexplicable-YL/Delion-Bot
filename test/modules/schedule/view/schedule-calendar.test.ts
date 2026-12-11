import { expect, it } from 'vitest';
import type { ScheduleTask } from '../../../../src/modules/schedule/contract';
import {
  dateKey,
  formatMonthDay,
  formatRunTime,
  groupRunsByDay,
  monthGridDays,
  monthLabel,
  runRangeLabel,
  sortDayRuns,
  startOfDay,
  type DayRun,
} from '../../../../src/modules/schedule/view/schedule-calendar';
import { localTimeZone } from '../../../../src/modules/schedule/view/schedule-format';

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

const run = (id: string, firstAt: string, lastAt = firstAt) => ({ id, firstAt, lastAt });

it('月视图按周一对齐并覆盖整月', () => {
  const february = monthGridDays(new Date(2026, 1, 1));
  expect(february).toHaveLength(35);
  expect(dateKey(february[0]!)).toBe('2026-01-26');
  expect(dateKey(february.at(-1)!)).toBe('2026-03-01');
  const march = monthGridDays(new Date(2026, 2, 1));
  expect(march).toHaveLength(42);
  expect(dateKey(march[0]!)).toBe('2026-02-23');
  expect(dateKey(march.at(-1)!)).toBe('2026-04-05');
  expect(startOfDay(new Date(2026, 1, 1, 18, 30))).toEqual(new Date(2026, 1, 1));
});

it('格式化月份、日期、时间和投递区间', () => {
  expect(monthLabel(new Date(2026, 1, 1))).toContain('2026');
  expect(formatMonthDay(new Date(2026, 1, 9))).toBe('2月9日');
  expect(formatRunTime('2026-12-10T01:05:00.000Z')).toMatch(/\d{2}:\d{2}/);
  expect(runRangeLabel(run('a', '2026-12-10T01:00:00.000Z'))).toBe(
    formatRunTime('2026-12-10T01:00:00.000Z'),
  );
  expect(runRangeLabel(run('a', '2026-12-10T01:00:00.000Z', '2026-12-10T03:00:00.000Z'))).toBe(
    `${formatRunTime('2026-12-10T01:00:00.000Z')} 至 ${formatRunTime('2026-12-10T03:00:00.000Z')}`,
  );
});

it('按天归组投递并跳过未知任务', () => {
  const daily = task({ title: '日报' });
  const weekly = task({ id: '33333333-3333-4333-8333-333333333333', title: '周报' });
  const grouped = groupRunsByDay(
    [
      run(daily.id, '2026-12-10T01:00:00.000Z'),
      run(weekly.id, '2026-12-10T02:00:00.000Z'),
      run('missing', '2026-12-11T01:00:00.000Z'),
    ],
    [daily, weekly],
  );
  expect([...grouped.keys()]).toEqual([dateKey(new Date('2026-12-10T01:00:00.000Z'))]);
  expect(grouped.get(dateKey(new Date('2026-12-10T01:00:00.000Z')))).toMatchObject([
    { task: { title: '日报' } },
    { task: { title: '周报' } },
  ]);
});

it('单日投递按状态、时间和名称排序', () => {
  const ended = task({ title: 'C 已结束', nextAt: null });
  const paused = task({ title: 'B 已暂停', enabled: false, nextAt: null });
  const enabled = task({ title: 'A 运行中' });
  const entry = (value: ScheduleTask, firstAt: string): DayRun => ({
    ...run(value.id, firstAt),
    task: value,
  });
  const runs = [
    entry(ended, '2026-12-10T01:00:00.000Z'),
    entry(paused, '2026-12-10T02:00:00.000Z'),
    entry(enabled, '2026-12-10T03:00:00.000Z'),
  ];
  expect(sortDayRuns(runs, 'default').map(({ task: value }) => value.title)).toEqual([
    'A 运行中',
    'B 已暂停',
    'C 已结束',
  ]);
  expect(sortDayRuns(runs, 'next').map(({ task: value }) => value.title)).toEqual([
    'C 已结束',
    'B 已暂停',
    'A 运行中',
  ]);
  expect(sortDayRuns(runs, 'name').map(({ task: value }) => value.title)).toEqual([
    'A 运行中',
    'B 已暂停',
    'C 已结束',
  ]);
  expect(
    sortDayRuns(
      [
        entry(
          task({ title: '旧', updatedAt: '2026-12-01T00:00:00.000Z' }),
          '2026-12-10T01:00:00.000Z',
        ),
        entry(
          task({
            title: '新',
            id: '44444444-4444-4444-8444-444444444444',
            updatedAt: '2026-12-09T00:00:00.000Z',
          }),
          '2026-12-10T02:00:00.000Z',
        ),
      ],
      'updated',
    ).map(({ task: value }) => value.title),
  ).toEqual(['新', '旧']);
});
