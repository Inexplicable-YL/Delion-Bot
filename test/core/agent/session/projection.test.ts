import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { expect, it } from 'vitest';
import { replayToolHistory } from '../../../../src/core/agent/session/repair';
import {
  COMPACTION_DETAILS,
  encodeMeta,
  projectAfterCompaction,
  projectCompactionHistory,
  projectLiveMessages,
  projectMessages,
  thinkingKey,
  thinkingTimes,
  THINKING_TIME,
  TURN_FAILURE,
  turnFailures,
} from '../../../../src/core/agent/session/projection';
import {
  preloadPi,
  requirePiSync,
  sessionUserMessageCount,
} from '../../../../src/core/agent/session/store';

it('counts user messages from branch history after compaction hides them from the projection', async () => {
  await preloadPi();
  const manager = requirePiSync().SessionManager.inMemory();
  manager.appendMessage({ role: 'user', content: '最早的问题', timestamp: 1 });
  const kept = manager.appendMessage({
    role: 'assistant',
    content: [{ type: 'text', text: '保留的回复' }],
    api: 'openai-completions',
    provider: 'nisyro',
    model: 'm',
    stopReason: 'stop',
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    timestamp: 2,
  });
  manager.appendCompaction('摘要', kept, 100);

  expect(manager.buildSessionContext().messages.some(({ role }) => role === 'user')).toBe(false);
  expect(sessionUserMessageCount(manager)).toBe(1);
});

it('思考时长从会话里的自定义记录还原，进行中的时长覆盖已保存值', () => {
  const branch = [
    {
      type: 'custom',
      customType: THINKING_TIME,
      data: {
        [thinkingKey(20, 0)]: { startedAt: 1000, finishedAt: 13500 },
        [thinkingKey(30, 0)]: { startedAt: 1, finishedAt: 2 },
      },
    },
    { type: 'custom', customType: THINKING_TIME, data: { broken: { startedAt: 'x' } } },
  ] as unknown as SessionEntry[];
  const times = thinkingTimes(
    { getBranch: () => branch },
    new Map([[thinkingKey(30, 0), { startedAt: 5000 }]]),
  );
  const messages = [
    { role: 'user', content: '想一想', timestamp: 10 },
    {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: '先想清楚' },
        { type: 'text', text: '好了' },
      ],
      stopReason: 'stop',
      timestamp: 20,
    },
  ] as unknown as AgentMessage[];
  const [, reply] = projectMessages(messages, undefined, false, undefined, times);
  expect(reply!.parts![0]).toEqual({
    type: 'reasoning',
    text: '先想清楚',
    startedAt: 1000,
    finishedAt: 13500,
  });
  expect(times.get(thinkingKey(30, 0))).toEqual({ startedAt: 5000 });
  expect(times.has('broken')).toBe(false);
});

it('失控保护停下的轮次在回复末尾显示原因，已有中断说明的回复不重复', async () => {
  await preloadPi();
  const manager = requirePiSync().SessionManager.inMemory();
  manager.appendCustomEntry(TURN_FAILURE, { turnId: 'loop', reason: 'ls 连续 5 次' });
  manager.appendCustomEntry(TURN_FAILURE, { turnId: 'error', reason: '重复说明' });
  manager.appendCustomEntry(TURN_FAILURE, { turnId: 7 });
  const failures = turnFailures(manager);
  expect(failures.map(({ turnId }) => turnId)).toEqual(['loop', 'error']);
  type Assistant = Extract<AgentMessage, { role: 'assistant' }>;
  const assistant = (
    fields: Pick<Assistant, 'content' | 'stopReason' | 'timestamp'> & Partial<Assistant>,
  ): Assistant => ({
    api: 'openai-completions',
    provider: 'nisyro',
    model: 'm',
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    role: 'assistant',
    ...fields,
  });
  const user = (turnId: string, timestamp: number): AgentMessage => ({
    role: 'user',
    content: `${encodeMeta({ turnId, body: turnId })}${turnId}`,
    timestamp,
  });
  const messages: AgentMessage[] = [
    user('loop', 10),
    assistant({
      content: [{ type: 'toolCall', id: 'c1', name: 'ls', arguments: { path: '.' } }],
      stopReason: 'toolUse',
      timestamp: 20,
    }),
    {
      role: 'toolResult',
      toolCallId: 'c1',
      toolName: 'ls',
      content: [{ type: 'text', text: '[runaway guard] Stopped' }],
      isError: true,
      timestamp: 30,
    },
    user('error', 40),
    assistant({ content: [], stopReason: 'error', errorMessage: '服务不可用', timestamp: 50 }),
  ];
  const [, loop, , error] = projectMessages(
    messages,
    undefined,
    false,
    undefined,
    undefined,
    failures,
  );
  expect(loop).toMatchObject({ turnId: 'loop', interrupted: true });
  expect(loop!.parts!.at(-1)).toEqual({ type: 'text', text: '本次执行中断：ls 连续 5 次' });
  expect(error!.parts).toEqual([{ type: 'text', text: '本次执行中断：服务不可用' }]);
});

it('a timestamped turn failure only marks the reply it described', async () => {
  await preloadPi();
  const manager = requirePiSync().SessionManager.inMemory();
  manager.appendCustomEntry(TURN_FAILURE, {
    turnId: 'retry',
    reason: '模型连续两次返回空回复',
    at: 220,
  });
  const usage = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
  const messages: AgentMessage[] = [
    {
      role: 'user',
      content: `${encodeMeta({ turnId: 'retry', body: '先问' })}先问`,
      timestamp: 10,
    },
    {
      role: 'assistant',
      content: [],
      api: 'openai-completions',
      provider: 'nisyro',
      model: 'm',
      stopReason: 'stop',
      usage,
      timestamp: 20,
      durationMs: 200,
    },
    {
      role: 'user',
      content: `${encodeMeta({ turnId: 'retry', body: '再问' })}再问`,
      timestamp: 300,
    },
    {
      role: 'assistant',
      content: [{ type: 'text', text: '成功回复' }],
      api: 'openai-completions',
      provider: 'nisyro',
      model: 'm',
      stopReason: 'stop',
      usage,
      timestamp: 310,
      durationMs: 10,
    },
  ];

  const replies = projectMessages(
    messages,
    undefined,
    false,
    undefined,
    undefined,
    turnFailures(manager),
  ).filter((message) => message.role === 'assistant');

  expect(replies[0]).toMatchObject({ turnId: 'retry', interrupted: true });
  expect(replies[1]).toMatchObject({ turnId: 'retry', content: '成功回复' });
  expect(replies[1]).not.toHaveProperty('interrupted');
});

it('重新打开压缩会话时，分隔线在当时最后一条消息之后，模型仍只保留选中的上下文', async () => {
  await preloadPi();
  const manager = requirePiSync().SessionManager.inMemory();
  manager.appendMessage({ role: 'user', content: '早期请求', timestamp: 1 });
  const kept = manager.appendMessage({ role: 'user', content: '保留的请求', timestamp: 2 });
  const reply = {
    role: 'assistant',
    content: [{ type: 'text', text: '压缩前的回复' }],
    stopReason: 'stop',
    timestamp: 3,
  } as Extract<AgentMessage, { role: 'assistant' }>;
  manager.appendMessage(reply);
  const entryId = manager.appendCompaction('压缩摘要', kept, 120_000);
  manager.appendCustomEntry(COMPACTION_DETAILS, {
    id: entryId,
    mode: 'manual',
    releasedTokens: 100_000,
  });

  expect(projectCompactionHistory(manager.getBranch()).map(({ content }) => content)).toEqual([
    '早期请求',
    '保留的请求',
    '压缩前的回复',
    '压缩摘要',
  ]);
  expect(projectCompactionHistory(manager.getBranch()).at(-1)).toMatchObject({
    entryId,
    compacted: true,
    compaction: { mode: 'manual', releasedTokens: 100_000 },
  });
  expect(projectAfterCompaction('closed', manager.getBranch())).toEqual({ entryId, messages: [] });
  expect(manager.buildSessionProjection().messages.filter(({ role }) => role === 'user')).toEqual([
    { role: 'user', content: '保留的请求', timestamp: 2 },
  ]);

  manager.appendMessage({
    ...reply,
    content: [{ type: 'text', text: '压缩后继续回复' }],
    timestamp: 4,
  });
  expect(
    projectAfterCompaction('closed', manager.getBranch())?.messages.map(({ content }) => content),
  ).toEqual(['压缩后继续回复']);

  manager.appendCompaction('第二次摘要', kept, 110_000);
  expect(
    projectCompactionHistory(manager.getBranch())
      .slice(-3)
      .map(({ content }) => content),
  ).toEqual(['压缩摘要', '压缩后继续回复', '第二次摘要']);
});

it('运行中投影复用已定型轮次，结果与全量投影一致且不改动实时工具步骤', () => {
  const reply = (timestamp: number, text: string) => ({
    role: 'assistant',
    content: [{ type: 'text', text }],
    stopReason: 'stop',
    timestamp,
  });
  const messages = [
    { role: 'user', content: '第一问', timestamp: 1 },
    reply(2, '第一答'),
    { role: 'user', content: '第二问', timestamp: 3 },
    {
      role: 'assistant',
      content: [{ type: 'toolCall', id: 't1', name: 'read', arguments: { path: 'a' } }],
      stopReason: 'toolUse',
      timestamp: 4,
    },
    {
      role: 'toolResult',
      toolCallId: 't1',
      toolName: 'read',
      content: [{ type: 'text', text: '内容' }],
      isError: false,
      timestamp: 5,
    },
  ] as unknown as AgentMessage[];
  const pending = new Map([['t1', { id: 't1', name: 'read', input: { path: 'a' }, startedAt: 4 }]]);
  const thinking = new Map();
  const first = projectLiveMessages('live-test', messages, pending, thinking);
  expect(first).toEqual(projectMessages(messages, pending, true, undefined, thinking));
  expect(pending.get('t1')).not.toHaveProperty('output');
  const next = [...messages, reply(6, '第二答')] as AgentMessage[];
  const second = projectLiveMessages('live-test', next, pending, thinking);
  expect(second).toEqual(projectMessages(next, pending, true, undefined, thinking));
  expect(second.slice(0, 2)).toEqual(first.slice(0, 2));
  expect(second[0]).toBe(first[0]);
  expect(second[1]).toBe(first[1]);
});

it('shows a conversation whose stored messages have no content', () => {
  const messages = [
    { role: 'user', content: null, timestamp: 1 },
    { role: 'assistant', content: null, stopReason: 'stop', timestamp: 2 },
    { role: 'user', content: 'next', timestamp: 3 },
  ];
  const restored: AgentMessage[] = JSON.parse(JSON.stringify(messages));
  expect(projectMessages(restored)).toMatchObject([
    { role: 'user', content: '' },
    { role: 'assistant', content: '' },
    { role: 'user', content: 'next' },
  ]);
  expect(replayToolHistory(restored)).toHaveLength(3);
});
