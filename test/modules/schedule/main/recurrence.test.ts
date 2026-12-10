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
