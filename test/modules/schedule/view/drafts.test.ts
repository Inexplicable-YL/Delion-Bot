import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ScheduleTask } from '../../../../src/modules/schedule/contract';
import {
  draftPatch,
  scheduleDraft,
  targetFromDraft,
  timingFromDraft,
  useScheduleDrafts,
} from '../../../../src/modules/schedule/view/drafts';
import {
  localDateTime,
  localTimeZone,
} from '../../../../src/modules/schedule/view/schedule-format';

const session = {
  sessionId: '22222222-2222-4222-8222-222222222222',
  projectId: '33333333-3333-4333-8333-333333333333',
  title: '会话',
};

const task = (overrides: Partial<ScheduleTask> = {}): ScheduleTask => ({
  id: '11111111-1111-4111-8111-111111111111',
  revision: 0,
  enabled: true,
  nextAt: '2026-12-10T01:00:00.000Z',
  session,
  lastDelivery: null,
  running: false,
  updatedAt: '2026-12-10T00:00:00.000Z',
  title: '日报',
  prompt: '总结今天的日程',
  timing: {
    frequency: 'weekly',
    start: '2026-12-10T09:00',
    timeZone: localTimeZone,
    interval: 2,
    weekdays: ['MO', 'WE'],
    monthDay: 10,
  },
  target: { kind: 'existing', sessionId: session.sessionId },
  color: 'peach',
  permission: 'plan',
  ...overrides,
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-10T00:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

it('新任务草稿使用合理默认值', () => {
  const draft = scheduleDraft();
  expect(draft).toMatchObject({
    title: '',
    prompt: '',
    frequency: 'daily',
    interval: 1,
    weekdays: ['MO'],
    target: 'reused',
    projectId: null,
    sessionId: '',
    color: 'slate',
    permission: null,
    enabled: true,
    timeZone: localTimeZone,
  });
  expect(draft.start).toBe(localDateTime(new Date(Date.now() + 10 * 60_000)));
  expect(draft.monthDay).toBe(Number(draft.start.slice(8, 10)));
});

it('从已有任务恢复草稿，包括自定义规则与投递目标', () => {
  expect(scheduleDraft(task())).toMatchObject({
    title: '日报',
    prompt: '总结今天的日程',
    frequency: 'weekly',
    interval: 2,
    weekdays: ['MO', 'WE'],
    monthDay: 10,
    target: 'existing',
    projectId: session.projectId,
    sessionId: session.sessionId,
    color: 'peach',
    permission: 'plan',
  });
  const custom = scheduleDraft(
    task({
      timing: { frequency: 'custom', rule: '0 9 * * *', timeZone: 'UTC' },
      target: { kind: 'new', projectId: null },
      session: null,
      permission: null,
    }),
  );
  expect(custom).toMatchObject({
    frequency: 'custom',
    rule: '0 9 * * *',
    timeZone: 'UTC',
    interval: 1,
    target: 'new',
    projectId: null,
  });
  expect(custom.start).toBe(localDateTime(new Date(Date.now() + 10 * 60_000)));
  expect(
    scheduleDraft(task({ target: { kind: 'reused', projectId: session.projectId } })).projectId,
  ).toBe(session.projectId);
});

it('草稿转换成时间规则和投递目标', () => {
  const base = scheduleDraft();
  expect(timingFromDraft({ ...base, frequency: 'monthly', monthDay: 3 })).toEqual({
    frequency: 'monthly',
    start: base.start,
    interval: 1,
    timeZone: base.timeZone,
    weekdays: ['MO'],
    monthDay: 3,
  });
  expect(timingFromDraft({ ...base, frequency: 'custom', rule: ' 0 9 * * * ' })).toEqual({
    frequency: 'custom',
    rule: '0 9 * * *',
    timeZone: base.timeZone,
  });
  expect(
    timingFromDraft({
      ...base,
      frequency: 'custom',
      rule: 'DTSTART:20261210T090000Z\nRRULE:FREQ=DAILY',
    }),
  ).toEqual({ frequency: 'custom', rule: 'DTSTART:20261210T090000Z\nRRULE:FREQ=DAILY' });
  expect(targetFromDraft({ ...base, target: 'existing', sessionId: session.sessionId })).toEqual({
    kind: 'existing',
    sessionId: session.sessionId,
  });
  expect(targetFromDraft({ ...base, target: 'new', projectId: session.projectId })).toEqual({
    kind: 'new',
    projectId: session.projectId,
  });
});

it('编辑草稿只为变化的字段生成补丁', () => {
  const base = task();
  const draft = scheduleDraft(base);
  expect(draftPatch(draft, base)).toEqual({});
  const patch = draftPatch(
    {
      ...draft,
      title: ' 周报 ',
      prompt: '列出本周进展',
      interval: 3,
      target: 'reused',
      color: 'teal',
      permission: null,
      enabled: false,
    },
    base,
  );
  expect(patch).toMatchObject({
    title: '周报',
    prompt: '列出本周进展',
    color: 'teal',
    permission: null,
    enabled: false,
    target: { kind: 'reused', projectId: session.projectId },
    timing: { frequency: 'weekly', interval: 3 },
  });
});

it('草稿存储按任务写入和清除', () => {
  const draft = scheduleDraft(task());
  useScheduleDrafts.getState().put('task', { draft, base: task() });
  expect(useScheduleDrafts.getState().entries.task?.draft.title).toBe('日报');
  useScheduleDrafts.getState().clear('task');
  expect(useScheduleDrafts.getState().entries).toEqual({});
});
