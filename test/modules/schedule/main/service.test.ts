import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { scheduleEditSchema, type ScheduleFields } from '../../../../src/modules/schedule/contract';
import { scheduleSchema } from '../../../../src/modules/schedule/data/schema';
import { notificationsSchema } from '../../../../src/modules/notifications/data/schema';
import {
  clearEndedSchedules,
  createSchedule,
  editSchedule,
  getSchedule,
  listSchedules,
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
const project = vi.hoisted(() => vi.fn<() => { id: string } | null>(() => ({ id: 'project' })));
vi.mock('../../../../src/modules/chat', () => chat);
vi.mock('../../../../src/core/ports', () => ({
  emit: vi.fn(),
  hostPorts: () => ({ database, projects: { find: project } }),
}));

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
  for (const statement of notificationsSchema.tables) db.exec(statement);
  db.exec('CREATE TABLE workspace_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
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

const delivery = (id: string, startedAt: string) => ({
  id,
  scheduledAt: startedAt,
  startedAt,
  deliveredAt: null,
  status: 'delivered' as const,
  source: 'scheduled' as const,
  session: null,
  error: null,
});

const insertDelivery = (taskId: string, value: ReturnType<typeof delivery>, pending = 0) =>
  db
    .prepare(
      'INSERT INTO schedule_deliveries (id, task_id, started_at, pending, data) VALUES (?, ?, ?, ?, ?)',
    )
    .run(value.id, taskId, value.startedAt, pending, JSON.stringify(value));

it('拒绝不存在的任务、过期版本和调度器未启动的运行', () => {
  const task = createSchedule(fields);
  expect(() => getSchedule(randomUUID())).toThrow('自动化任务不存在');
  expect(() =>
    editSchedule({ id: task.id, revision: task.revision + 1, patch: { title: '改名' } }),
  ).toThrow('任务已更新，请重新打开后修改');
  expect(() => removeSchedule(randomUUID())).toThrow('自动化任务不存在');
  expect(() => runSchedule(task.id)).toThrow('自动化任务调度器尚未启动');
});

it('投递记录按 20 条分页', () => {
  const task = createSchedule(fields);
  for (let index = 0; index < 21; index += 1)
    insertDelivery(
      task.id,
      delivery(
        randomUUID(),
        new Date(Date.parse('2026-12-10T00:00:00.000Z') + index * 60_000).toISOString(),
      ),
    );
  const first = scheduleHistory({ id: task.id, offset: 0 });
  expect(first.items).toHaveLength(20);
  expect(first.nextOffset).toBe(20);
  expect(scheduleHistory({ id: task.id, offset: 20 })).toMatchObject({
    items: [{ status: 'delivered' }],
    nextOffset: null,
  });
});

it('创建任务时校验已有对话和项目目标', () => {
  const sessionId = randomUUID();
  const existing = createSchedule({ ...fields, target: { kind: 'existing', sessionId } });
  expect(chat.scheduledChat).toHaveBeenCalledWith(sessionId);
  expect(existing.session).toMatchObject({ sessionId });
  project.mockReturnValueOnce(null);
  expect(() =>
    createSchedule({ ...fields, target: { kind: 'reused', projectId: randomUUID() } }),
  ).toThrow('所选项目已不存在');
  expect(() =>
    createSchedule({
      ...fields,
      timing: {
        frequency: 'custom',
        rule: 'DTSTART:20200101T090000Z\nRRULE:FREQ=DAILY;COUNT=1',
      },
    }),
  ).toThrow('请选择将来的运行时间');
});

it('重启后继续投递未完成的记录', async () => {
  const task = createSchedule(fields);
  editSchedule({ id: task.id, revision: task.revision, patch: { enabled: false } });
  insertDelivery(task.id, delivery(randomUUID(), '2026-12-10T00:00:00.000Z'), 1);
  vi.setSystemTime(new Date('2026-12-10T02:00:00Z'));
  stop = startSchedules();
  await vi.advanceTimersByTimeAsync(1000);
  expect(chat.sendScheduledMessage).toHaveBeenCalledOnce();
  expect(scheduleHistory({ id: task.id, offset: 0 }).items[0]).toMatchObject({
    status: 'delivered',
  });
});

it('会话未接收投递时记录失败', async () => {
  const task = createSchedule(fields);
  chat.sendScheduledMessage.mockImplementationOnce(async () => null);
  stop = startSchedules();
  runSchedule(task.id);
  await vi.advanceTimersByTimeAsync(1);
  expect(getSchedule(task.id).lastDelivery).toMatchObject({
    status: 'failed',
    error: '会话未接收任务消息',
  });
  expect(db.prepare('SELECT source, href FROM notifications').all()).toEqual([
    { source: 'schedule', href: JSON.stringify({ taskId: task.id }) },
  ]);
});

it('投递进行中时不能编辑或删除', async () => {
  const task = createSchedule(fields);
  chat.sendScheduledMessage.mockImplementationOnce(() => new Promise(() => {}));
  stop = startSchedules();
  runSchedule(task.id);
  await vi.advanceTimersByTimeAsync(1);
  expect(() =>
    editSchedule({ id: task.id, revision: task.revision, patch: { title: '改名' } }),
  ).toThrow('请等待本次投递完成');
  expect(() => removeSchedule(task.id)).toThrow('请等待本次投递完成');
});

it('已结束的任务重新启用前必须设置新的运行时间，清理只删除已结束任务', async () => {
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
  vi.setSystemTime(new Date('2026-12-10T02:00:00Z'));
  stop = startSchedules();
  await vi.advanceTimersByTimeAsync(1000);
  expect(getSchedule(once.id).nextAt).toBeNull();
  expect(() =>
    editSchedule({
      id: once.id,
      revision: getSchedule(once.id).revision,
      patch: { enabled: true },
    }),
  ).toThrow('任务已结束，请先设置新的运行时间');
  expect(clearEndedSchedules()).toBe(1);
  expect(listSchedules().map(({ id }) => id)).toEqual([daily.id]);
});
