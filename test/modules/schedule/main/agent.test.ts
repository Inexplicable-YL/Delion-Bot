import { expect, it, vi } from 'vitest';

const service = vi.hoisted(() => ({
  createSchedule: vi.fn(() => ({ id: 'created' })),
  editSchedule: vi.fn((input: unknown) => input),
  getSchedule: vi.fn(() => ({ id: 'viewed' })),
  listSchedules: vi.fn(() => []),
  removeSchedule: vi.fn(),
}));
const chat = vi.hoisted(() => ({
  scheduledChat: vi.fn(() => ({ sessionId: 'session-1', projectId: null, title: '会话' })),
}));
vi.mock('../../../../src/modules/schedule/main/service', () => service);
vi.mock('../../../../src/modules/chat', () => chat);

import { scheduleDomain } from '../../../../src/modules/schedule/main/agent';

const taskId = '11111111-1111-4111-8111-111111111111';
const fields = {
  title: '日报',
  prompt: '总结今天',
  timing: {
    frequency: 'daily' as const,
    start: '2026-12-10T09:00',
    timeZone: 'Asia/Shanghai',
    interval: 1,
    weekdays: [],
    monthDay: 10,
  },
};

it('列出和查看任务时校验并返回实时数据', () => {
  expect(scheduleDomain.commands.schedule_list.execute({}, 'session-1')).toMatchObject({
    tasks: [],
    timeZone: expect.any(String),
  });
  expect(chat.scheduledChat).toHaveBeenCalledWith('session-1');
  expect(scheduleDomain.commands.schedule_view.execute({ id: taskId }, 'session-1')).toEqual({
    id: 'viewed',
  });
  expect(service.getSchedule).toHaveBeenCalledWith(taskId);
});

it('创建任务时默认为当前会话投递，缺少目标时报错', () => {
  expect(() => scheduleDomain.commands.schedule_create.execute(fields)).toThrow(
    'Select a delivery target.',
  );
  expect(scheduleDomain.commands.schedule_create.execute(fields, 'session-1')).toMatchObject({
    id: 'created',
  });
  expect(service.createSchedule).toHaveBeenLastCalledWith({
    ...fields,
    color: 'slate',
    permission: null,
    target: { kind: 'existing', sessionId: 'session-1' },
  });
  const target = { kind: 'new', projectId: null } as const;
  scheduleDomain.commands.schedule_create.execute({ ...fields, target }, 'session-1');
  expect(service.createSchedule).toHaveBeenLastCalledWith({
    ...fields,
    color: 'slate',
    permission: null,
    target,
  });
});

it('编辑和删除任务转发给服务', () => {
  const input = { id: taskId, revision: 2, patch: { title: '改名' } };
  expect(scheduleDomain.commands.schedule_edit.execute(input, 'session-1')).toEqual(input);
  expect(service.editSchedule).toHaveBeenCalledWith(input);
  scheduleDomain.commands.schedule_remove.execute({ id: taskId }, 'session-1');
  expect(service.removeSchedule).toHaveBeenCalledWith(taskId);
});
