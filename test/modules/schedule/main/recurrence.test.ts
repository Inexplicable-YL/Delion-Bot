import { expect, it } from 'vitest';
import { occurrenceTime, scheduleRule } from '../../../../src/modules/schedule/main/recurrence';

it('按任务时区跳过夏令时缺少的本地时间', () => {
  const rule = scheduleRule({
    frequency: 'daily',
    start: '2026-03-07T02:30',
    timeZone: 'America/New_York',
    interval: 1,
    weekdays: [],
    monthDay: 1,
  });
  expect(occurrenceTime(rule.next(new Date('2026-03-07T09:00:00Z')))).toBe(
    '2026-03-09T06:30:00.000Z',
  );
});

it('每月日期超出当月天数时使用月末', () => {
  const rule = scheduleRule({
    frequency: 'monthly',
    start: '2026-01-31T09:00',
    timeZone: 'Asia/Shanghai',
    interval: 1,
    weekdays: [],
    monthDay: 31,
  });
  expect(occurrenceTime(rule.next(new Date('2026-02-01T00:00:00Z')))).toBe(
    '2026-02-28T01:00:00.000Z',
  );
});

it('自定义规则支持显式 UTC 和有限次数', () => {
  const rule = scheduleRule({
    frequency: 'custom',
    rule: 'DTSTART:20261210T090000Z\nRRULE:FREQ=DAILY;COUNT=1',
  });
  expect(occurrenceTime(rule.next(new Date('2026-12-10T08:00:00Z')))).toBe(
    '2026-12-10T09:00:00.000Z',
  );
  expect(rule.next(new Date('2026-12-10T09:00:00Z'))).toBeNull();
});

it('五种预设频率生成对应规则', () => {
  const base = { start: '2026-12-10T09:00', timeZone: 'Asia/Shanghai', monthDay: 1 };
  const next = (timing: Parameters<typeof scheduleRule>[0], after: string) =>
    occurrenceTime(scheduleRule(timing).next(new Date(after)));
  expect(
    next({ ...base, frequency: 'minutes', interval: 15, weekdays: [] }, '2026-12-10T01:00:00Z'),
  ).toBe('2026-12-10T01:15:00.000Z');
  expect(
    next({ ...base, frequency: 'hours', interval: 2, weekdays: [] }, '2026-12-10T01:00:00Z'),
  ).toBe('2026-12-10T03:00:00.000Z');
  expect(
    next(
      { ...base, frequency: 'weekly', interval: 1, weekdays: ['MO', 'WE'] },
      '2026-12-10T01:00:00Z',
    ),
  ).toBe('2026-12-14T01:00:00.000Z');
  expect(
    next({ ...base, frequency: 'weekdays', interval: 1, weekdays: [] }, '2026-12-10T01:00:00Z'),
  ).toBe('2026-12-11T01:00:00.000Z');
  const once = scheduleRule({ ...base, frequency: 'once', interval: 1, weekdays: [] });
  expect(occurrenceTime(once.next(new Date('2026-12-10T00:00:00Z')))).toBe(
    '2026-12-10T01:00:00.000Z',
  );
  expect(once.next(new Date('2026-12-10T01:00:00Z'))).toBeNull();
});

it('五字段 Cron 需要时区，六字段或无效规则会拒绝', () => {
  const cron = scheduleRule({ frequency: 'custom', rule: '30 8 * * *', timeZone: 'Asia/Shanghai' });
  expect(cron.next(new Date('2026-12-10T00:00:00Z'))).toEqual({
    epochMilliseconds: Date.parse('2026-12-10T00:30:00.000Z'),
  });
  expect(() => scheduleRule({ frequency: 'custom', rule: '30 8 * * *' })).toThrow(
    '请输入含时区的 DTSTART 和 RRULE',
  );
  expect(() => scheduleRule({ frequency: 'custom', rule: '99 8 * * *', timeZone: 'UTC' })).toThrow(
    '请输入有效的五字段 Cron 表达式和时区',
  );
  expect(() =>
    scheduleRule({
      frequency: 'custom',
      rule: 'DTSTART:20261210T090000Z\nRRULE:FREQ=MINUTELY;BYSECOND=1,2',
    }),
  ).toThrow('时间规则无效，请检查开始时间、时区和重复设置');
  expect(occurrenceTime(null)).toBeNull();
});

it('每周规则至少选择一个星期', () => {
  expect(() =>
    scheduleRule({
      frequency: 'weekly',
      start: '2026-12-10T09:00',
      timeZone: 'Asia/Shanghai',
      interval: 1,
      weekdays: [],
      monthDay: 1,
    }),
  ).toThrow('请至少选择一个星期');
});
