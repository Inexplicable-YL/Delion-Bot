import { describe, expect, it, vi } from 'vitest';
import type {
  ChatSessionSummary,
  ChatStreamEvent,
  WorkspaceChat,
} from '../../../../../src/core/protocol/agent';

const { invoke, listeners } = vi.hoisted(() => {
  const listeners: Record<string, Array<(payload: unknown) => void>> = {};
  const invoke = vi.fn<(channel: string, input: unknown) => Promise<unknown>>();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      nisyro: {
        bridge: {
          invoke,
          subscribe: (channel: string, listener: (payload: unknown) => void) => {
            (listeners[channel] ??= []).push(listener);
            return () => {};
          },
        },
      },
    },
  });
  return { invoke, listeners };
});
import { poolKey, useSessions } from '../../../../../src/modules/chat/view/session/sessions';

const pushUpdate = (
  sessionId: string,
  { messages, ...chat }: WorkspaceChat,
  delta: { base: number; from: number } = { base: 0, from: 0 },
) => listeners['agent:session-update']![0]!({ sessionId, chat, ...delta, messages });
const pushStream = (event: ChatStreamEvent) => listeners['agent:session-stream']![0]!(event);

function summary(id: string, updatedAt = '2026-09-29T10:00:00.000Z'): ChatSessionSummary {
  return { id, title: `会话 ${id}`, updatedAt, createdAt: updatedAt };
}

function chat(sessionId: string, messageCount: number): WorkspaceChat {
  return {
    sessionId,
    projectId: null,
    cwd: null,
    configured: true,
    providerId: null,
    providerName: null,
    model: 'm',
    modelUnavailable: false,
    effortLevels: [],
    effort: null,
    messages: Array.from({ length: messageCount }, () => ({
      role: 'user' as const,
      content: 'hi',
    })),
  };
}

describe('sessions mirror store', () => {
  it('refresh 经 list-sessions 读取并按池缓存列表', async () => {
    invoke.mockResolvedValue([summary('s1'), summary('s2')]);
    useSessions.setState({ lists: {}, chats: {} });
    await useSessions.getState().refresh('p1');
    expect(invoke).toHaveBeenCalledWith('chat:listSessions', { projectId: 'p1' });
    expect(useSessions.getState().lists[poolKey('p1')]?.map((item) => item.id)).toEqual([
      's1',
      's2',
    ]);
  });

  it('流式增量只替换运行中会话的末条 assistant 消息，历史消息保持对象身份', () => {
    useSessions.setState({ chats: {} });
    pushUpdate('s1', {
      ...chat('s1', 1),
      running: true,
      messages: [
        { role: 'user', content: '问' },
        { role: 'assistant', content: '', startedAt: 100, parts: [] },
      ],
    });
    const history = useSessions.getState().chats['s1']!;
    const userMessage = history.messages[0]!;
    pushStream({
      sessionId: 's1',
      activeTool: 'Read',
      message: { role: 'assistant', content: '正在回答', startedAt: 100, parts: [] },
    });
    const merged = useSessions.getState().chats['s1']!;
    expect(merged.messages).toHaveLength(2);
    expect(merged.messages[1]).toMatchObject({ content: '正在回答' });
    expect(merged.activeTool).toBe('Read');
    expect(merged.messages[0]).toBe(userMessage);
    useSessions.setState({ chats: { s2: { ...chat('s2', 1), running: false } } });
    pushStream({
      sessionId: 's2',
      message: { role: 'assistant', content: '迟到增量', startedAt: 200, parts: [] },
    });
    expect(useSessions.getState().chats['s2']?.messages).toHaveLength(1);
  });

  it('appends text and reasoning at matching offsets and ignores stale deltas', () => {
    pushUpdate('delta', {
      ...chat('delta', 1),
      running: true,
      messages: [
        {
          role: 'assistant',
          startedAt: 41,
          content: '',
          parts: [{ type: 'reasoning', text: 'a' }],
        },
      ],
    });
    const current = () => useSessions.getState().chats.delta!.messages.at(-1)!;
    const delta = { startedAt: 41, type: 'reasoning' as const, offset: 1, text: 'b' };
    pushStream({ sessionId: 'delta', delta });
    expect(current()).toMatchObject({ content: '', parts: [{ text: 'ab' }] });
    pushStream({
      sessionId: 'delta',
      message: {
        ...current(),
        content: 'x',
        parts: [...current().parts!, { type: 'text', text: 'x' }],
      },
    });
    for (let i = 0; i < 2; i++)
      pushStream({ sessionId: 'delta', delta: { ...delta, type: 'text', text: 'y' } });
    expect(current()).toMatchObject({ content: 'xy', parts: [{ text: 'ab' }, { text: 'xy' }] });
  });

  it('流式增量不重传工具图片，替换末条消息时按 toolCallId 回填', () => {
    useSessions.setState({ chats: {} });
    const image = { mimeType: 'image/jpeg', data: 'aGVsbG8=' };
    const step = (withImage: boolean) => ({
      id: 't1',
      name: 'read',
      input: { path: '05.jpg' },
      output: {
        text: 'Read image file [image/jpeg]',
        ...(withImage ? { image } : {}),
      },
      finishedAt: 2,
    });
    pushUpdate('s1', {
      ...chat('s1', 1),
      running: true,
      messages: [
        { role: 'user', content: '看图' },
        {
          role: 'assistant',
          content: '',
          startedAt: 100,
          toolResults: [step(true)],
          parts: [{ type: 'tools', results: [step(true)] }],
        },
      ],
    });
    pushStream({
      sessionId: 's1',
      message: {
        role: 'assistant',
        content: '看到了',
        startedAt: 100,
        toolResults: [step(false)],
        parts: [{ type: 'tools', results: [step(false)] }],
      },
    });
    const merged = useSessions.getState().chats['s1']!.messages[1]!;
    expect(merged.toolResults?.[0]?.output?.image).toEqual(image);
    const part = merged.parts?.[0];
    expect(part?.type === 'tools' && part.results[0]?.output?.image).toEqual(image);
  });

  it('会话条数变化的推送触发该池列表重读，侧栏标题与排序才跟得上', async () => {
    vi.useFakeTimers();
    invoke.mockResolvedValue([summary('s1')]);
    useSessions.setState({ lists: {}, chats: { s1: chat('s1', 0) } });

    pushUpdate('s1', chat('s1', 1));
    await vi.advanceTimersByTimeAsync(0);
    expect(invoke).toHaveBeenCalledWith('chat:listSessions', { projectId: null });
    expect(useSessions.getState().lists.general?.map((item) => item.id)).toEqual(['s1']);

    invoke.mockClear();
    pushUpdate('s1', chat('s1', 1));
    await vi.advanceTimersByTimeAsync(1000);
    expect(invoke).not.toHaveBeenCalled();

    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('增量推送在修订号对得上时只替换变化部分，对不上时重新读取完整会话', async () => {
    useSessions.setState({ chats: {} });
    pushUpdate('s1', { ...chat('s1', 2), revision: 1 });
    const prefix = useSessions.getState().chats['s1']!.messages[0];
    pushUpdate(
      's1',
      { ...chat('s1', 0), revision: 2, messages: [{ role: 'user', content: '新' }] },
      { base: 1, from: 1 },
    );
    const updated = useSessions.getState().chats['s1']!;
    expect(updated.revision).toBe(2);
    expect(updated.messages.map(({ content }) => content)).toEqual(['hi', '新']);
    expect(updated.messages[0]).toBe(prefix);

    const fresh = { ...chat('s1', 3), revision: 5 };
    invoke.mockResolvedValue(fresh);
    pushUpdate('s1', { ...chat('s1', 0), revision: 5 }, { base: 4, from: 2 });
    expect(invoke).toHaveBeenCalledWith('agent:open-session', { sessionId: 's1' });
    await vi.waitFor(() => expect(useSessions.getState().chats['s1']).toEqual(fresh));

    invoke.mockResolvedValue({ ...fresh, sessionId: 's2' });
    pushUpdate('s2', { ...chat('s2', 0), revision: 3 }, { base: 2, from: 1 });
    await vi.waitFor(() => expect(useSessions.getState().chats['s2']?.messages).toHaveLength(3));
  });

  it('forgetSession 同时清出快照缓存与各池列表条目', () => {
    useSessions.setState({
      lists: {
        [poolKey('p1')]: [summary('s1'), summary('s2')],
        general: [summary('g1')],
      },
      chats: { s1: chat('s1', 1) },
    });
    useSessions.getState().forgetSession('s1');
    expect(useSessions.getState().chats['s1']).toBeUndefined();
    expect(useSessions.getState().lists[poolKey('p1')]?.map((item) => item.id)).toEqual(['s2']);
    expect(useSessions.getState().lists.general).toHaveLength(1);
  });
});

it('recovers a missing stream segment once and ignores a late snapshot after a replacement', async () => {
  const sessionId = 'gap';
  const reply = (text: string) => ({
    role: 'assistant' as const,
    content: text,
    startedAt: 19,
    parts: [{ type: 'text' as const, text }],
  });
  const initial = { ...chat(sessionId, 0), running: true, messages: [reply('a')] };
  useSessions.setState({ chats: { [sessionId]: initial } });
  const send = (offset: number, text: string) =>
    pushStream({ sessionId, delta: { startedAt: 19, type: 'text', offset, text } });
  invoke.mockClear();
  invoke.mockResolvedValueOnce({ ...initial, messages: [reply('abcd')] });
  send(2, 'c');
  send(3, 'd');
  expect(invoke).toHaveBeenCalledTimes(1);
  await vi.waitFor(() =>
    expect(useSessions.getState().chats[sessionId]?.messages[0]?.content).toBe('abcd'),
  );
  send(4, 'e');
  expect(useSessions.getState().chats[sessionId]?.messages[0]?.content).toBe('abcde');
  invoke.mockResolvedValueOnce({ ...initial, messages: [reply('abcdefg')] });
  send(6, 'g');
  pushStream({ sessionId, message: reply('replacement') });
  await Promise.resolve();
  expect(useSessions.getState().chats[sessionId]?.messages[0]?.content).toBe('replacement');
});
