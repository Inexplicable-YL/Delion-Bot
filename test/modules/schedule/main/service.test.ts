import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { scheduleEditSchema, type ScheduleFields } from '../../../../src/modules/schedule/contract';
import { scheduleSchema } from '../../../../src/modules/schedule/data/schema';
import {
  createSchedule,
  editSchedule,
  getSchedule,
  removeSchedule,
  runSchedule,
  scheduleHistory,
  scheduleOccurrences,
  startSchedules,
} from '../../../../src/modules/schedule/main/service';

const chat = vi.hoisted(() => ({
  createScheduledChat: vi.fn(),
  scheduledChat: vi.fn(),
  sendScheduledMessage: vi.fn(),
}));
const database = vi.hoisted(() => vi.fn());
vi.mock('../../../../src/modules/chat', () => chat);
vi.mock('../../../../src/core/ports', () => ({ emit: vi.fn(), hostPorts: () => ({ database }) }));

const fields: ScheduleFields = {
  title: '每日简报',
  prompt: '汇总今天的日程',
  timing: {
    frequency: 'daily',
    start: '2026-12-10T09:00',
    timeZone: 'Asia/Shanghai',
    interval: 1,
    weekdays: [],
    monthDay: 1,
  },
  target: { kind: 'reused', projectId: null },
  color: 'slate',
  permission: null,
};

let db: DatabaseSync;
let stop: (() => void) | undefined;

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-10T00:00:00Z'));
  db = new DatabaseSync(':memory:');
  for (const statement of scheduleSchema.tables) db.exec(statement);
  database.mockReturnValue(
    Object.assign(db, {
      transaction: (write: () => void) => () => {
        db.exec('BEGIN');
        try {
          write();
          db.exec('COMMIT');
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      },
    }),
  );
  chat.createScheduledChat.mockImplementation((projectId: string | null, title: string) => ({
    sessionId: randomUUID(),
    projectId,
    title,
  }));
  chat.scheduledChat.mockImplementation((sessionId: string) => ({
    sessionId,
    projectId: null,
    title: fields.title,
  }));
  chat.sendScheduledMessage.mockImplementation(
    async (_id, _request, _signal, delivered: () => void) => {
      delivered();
      return '已汇总今天的日程';
    },
  );
});

afterEach(() => {
  stop?.();
  stop = undefined;
  db.close();
  vi.useRealTimers();
});

it('重启后只补发最近一次，并在后续运行复用同一对话', async () => {
  const task = createSchedule(fields);
  vi.setSystemTime(new Date('2026-12-13T04:00:00Z'));
  stop = startSchedules();
  await vi.advanceTimersByTimeAsync(1000);
  const first = scheduleHistory({ id: task.id, offset: 0 }).items[0]!;
  expect(first).toMatchObject({
    status: 'delivered',
    scheduledAt: '2026-12-13T01:00:00.000Z',
    reply: '已汇总今天的日程',
  });
  expect(getSchedule(task.id).nextAt).toBe('2026-12-14T01:00:00.000Z');
  expect(chat.sendScheduledMessage).toHaveBeenCalledWith(
    first.session?.sessionId,
    { title: fields.title, prompt: fields.prompt, manual: false, permission: null },
    expect.anything(),
    expect.any(Function),
  );

  vi.setSystemTime(new Date('2026-12-14T01:00:00Z'));
  await vi.advanceTimersByTimeAsync(1000);
  expect(chat.createScheduledChat).toHaveBeenCalledTimes(1);
  expect(chat.sendScheduledMessage).toHaveBeenCalledTimes(2);
  const history = scheduleHistory({ id: task.id, offset: 0 });
  expect(history.items.map(({ session }) => session?.sessionId)).toEqual([
    first.session?.sessionId,
    first.session?.sessionId,
  ]);
});

it('编辑任务时保留已保存的颜色', () => {
  const task = createSchedule({ ...fields, color: 'blue' });
  const patch = scheduleEditSchema.shape.patch.parse({ title: '新的名称' });
  const edited = editSchedule({ id: task.id, revision: task.revision, patch });
  expect(edited).toMatchObject({ title: '新的名称', color: 'blue' });
});

it('投递时带上任务设置的权限', async () => {
  const task = createSchedule({ ...fields, permission: 'approval' });
  stop = startSchedules();
  runSchedule(task.id);
  await vi.advanceTimersByTimeAsync(1);
  expect(chat.sendScheduledMessage).toHaveBeenCalledWith(
    expect.any(String),
    { title: fields.title, prompt: fields.prompt, manual: true, permission: 'approval' },
    expect.anything(),
    expect.any(Function),
  );
});

it('暂停保留记录，手动投递失败可见，删除清除记录', async () => {
  const task = createSchedule(fields);
  const paused = editSchedule({ id: task.id, revision: task.revision, patch: { enabled: false } });
  vi.setSystemTime(new Date('2026-12-10T01:00:00Z'));
  stop = startSchedules();
  await vi.advanceTimersByTimeAsync(1000);
  expect(chat.sendScheduledMessage).not.toHaveBeenCalled();

  chat.sendScheduledMessage.mockRejectedValueOnce(new Error('会话已归档'));
  runSchedule(task.id);
  await vi.advanceTimersByTimeAsync(1);
  expect(getSchedule(task.id)).toMatchObject({
    enabled: false,
    nextAt: null,
    lastDelivery: { status: 'failed', source: 'manual', error: '会话已归档' },
  });
  expect(() => runSchedule(task.id)).toThrow('至少间隔一分钟');
  expect(
    editSchedule({ id: task.id, revision: paused.revision, patch: { enabled: true } }).nextAt,
  ).toBe('2026-12-11T01:00:00.000Z');
  removeSchedule(task.id);
  expect(scheduleHistory({ id: task.id, offset: 0 }).items).toEqual([]);
});

it('日历给出暂停任务未来的运行时间，以及已结束任务的历史运行时间', async () => {
  const once = createSchedule({
    ...fields,
    timing: {
      frequency: 'once',
      start: '2026-12-10T09:00',
      timeZone: 'Asia/Shanghai',
      interval: 1,
      weekdays: [],
      monthDay: 10,
    },
  });
  const daily = createSchedule(fields);
  editSchedule({ id: daily.id, revision: daily.revision, patch: { enabled: false } });
  vi.setSystemTime(new Date('2026-12-10T02:00:00Z'));
  stop = startSchedules();
  await vi.advanceTimersByTimeAsync(1000);
  expect(getSchedule(once.id).nextAt).toBeNull();
  const runs = scheduleOccurrences({
    from: '2026-12-01T00:00:00.000Z',
    to: '2026-12-31T00:00:00.000Z',
  });
  expect(runs.filter(({ id }) => id === once.id).map(({ firstAt }) => firstAt)).toEqual([
    '2026-12-10T01:00:00.000Z',
  ]);
  const paused = runs.filter(({ id }) => id === daily.id);
  expect(paused.length).toBeGreaterThan(0);
  expect(paused.every(({ firstAt }) => Date.parse(firstAt) >= Date.now())).toBe(true);
});
