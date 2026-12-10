import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ScheduleFields } from '../../../../src/modules/schedule/contract';
import { scheduleSchema } from '../../../../src/modules/schedule/data/schema';
import {
  createSchedule,
  editSchedule,
  getSchedule,
  removeSchedule,
  runSchedule,
  scheduleHistory,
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
    async (_id, _prompt, _signal, delivered: () => void) => {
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
