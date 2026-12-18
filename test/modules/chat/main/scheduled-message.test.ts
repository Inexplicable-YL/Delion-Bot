import { expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({
  askSession: vi.fn(),
}));
const store = vi.hoisted(() => ({
  insertSession: vi.fn(),
  listSessions: vi.fn(),
  preloadPi: vi.fn(),
  row: vi.fn(),
  sessionCwd: vi.fn(),
  storeTitle: vi.fn(),
}));
const providers = vi.hoisted(() => ({ usableLlmProviders: vi.fn() }));
vi.mock('../../../../src/core/agent/session/run', () => session);
vi.mock('../../../../src/core/agent/session/store', () => store);
vi.mock('../../../../src/core/agent/model/providers', () => providers);

import {
  createScheduledChat,
  schedulableChats,
  scheduledChat,
  sendScheduledMessage,
} from '../../../../src/modules/chat/main/scheduled-message';

it('可投递会话只列出主会话的 id 与标题', () => {
  store.listSessions.mockReturnValue([
    { id: 'session-1', title: '第一个会话' },
    { id: 'session-2', title: '第二个会话' },
  ]);
  expect(schedulableChats('project-1')).toEqual([
    { sessionId: 'session-1', title: '第一个会话', projectId: 'project-1' },
    { sessionId: 'session-2', title: '第二个会话', projectId: 'project-1' },
  ]);
  expect(store.listSessions).toHaveBeenCalledWith('project-1', '', true);
});

it('投递目标必须是可用的主会话', () => {
  store.row.mockReturnValue({
    id: 'session-1',
    archived: false,
    parent_id: null,
    project_id: null,
    title: '会话',
  });
  expect(scheduledChat('session-1')).toEqual({
    sessionId: 'session-1',
    projectId: null,
    title: '会话',
  });
  store.row.mockReturnValueOnce({ archived: true, parent_id: null });
  expect(() => scheduledChat('session-1')).toThrow('请选择可用的主会话');
  store.row.mockReturnValueOnce({ archived: false, parent_id: 'parent' });
  expect(() => scheduledChat('session-1')).toThrow('请选择可用的主会话');
});

it('新建投递会话需要已启用的模型', () => {
  providers.usableLlmProviders.mockReturnValueOnce([]);
  expect(() => createScheduledChat(null, '日报')).toThrow('请先配置并启用模型');
  providers.usableLlmProviders.mockReturnValueOnce([{ provider: 'deepseek' }]);
  store.insertSession.mockReturnValueOnce('session-9');
  expect(createScheduledChat('project-1', '日报')).toEqual({
    sessionId: 'session-9',
    projectId: 'project-1',
    title: '日报',
  });
  expect(store.sessionCwd).toHaveBeenCalledWith('project-1', null);
  expect(store.storeTitle).toHaveBeenCalledWith('session-9', '日报');
});

it('投递消息带上任务上下文、权限与送达回调，并返回助手回复', async () => {
  session.askSession.mockResolvedValueOnce({
    messages: [
      { role: 'user', content: '[自动化任务] 日报' },
      { role: 'assistant', content: '  今日汇总  ' },
    ],
  });
  const delivered = vi.fn();
  const signal = new AbortController().signal;
  await expect(
    sendScheduledMessage(
      'session-1',
      { title: '日报', prompt: '总结今天', manual: true, permission: 'auto-approval' },
      signal,
      delivered,
    ),
  ).resolves.toBe('今日汇总');
  expect(store.preloadPi).toHaveBeenCalled();
  expect(session.askSession).toHaveBeenCalledWith(
    'session-1',
    {
      text: '[自动化任务 · 手动运行] 日报\n\n总结今天',
      attachments: [],
      context: [],
      comments: [],
      scheduled: { title: '日报', manual: true },
    },
    undefined,
    { signal, onDelivered: delivered, mode: 'auto-approval' },
  );
});

it('没有助手回复时不返回内容，未设置权限时不传模式', async () => {
  session.askSession.mockResolvedValueOnce({ messages: [{ role: 'user', content: '日报' }] });
  await expect(
    sendScheduledMessage(
      'session-1',
      { title: '日报', prompt: '总结今天', manual: false, permission: null },
      new AbortController().signal,
      vi.fn(),
    ),
  ).resolves.toBeNull();
  expect(session.askSession.mock.calls[0]?.[1]).toMatchObject({
    text: '[自动化任务] 日报\n\n总结今天',
  });
  expect(session.askSession.mock.calls[0]?.[3]).not.toHaveProperty('mode');
});
