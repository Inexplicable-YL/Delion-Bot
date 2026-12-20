import { channel } from 'node:diagnostics_channel';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AssistantMessage } from '@earendil-works/pi-ai';
import type Database from 'better-sqlite3';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { StoredLlmProvider } from '../../../../src/core/agent/model/llm-config';
import { mockFrames, type MockOpenAiServer } from '../mock-openai-server';

const root = mkdtempSync(join(tmpdir(), 'nisyro-retry-'));
const state = vi.hoisted(() => ({
  db: null as Database.Database | null,
  provider: null as StoredLlmProvider | null,
}));
vi.mock('electron', () => ({ app: { getPath: () => root }, shell: {} }));
vi.mock('../../../../src/core/agent/model/providers', () => ({
  llmProviders: () => (state.provider ? [state.provider] : []),
  usableLlmProviders: () => (state.provider ? [state.provider] : []),
}));
vi.mock('../../../../src/core/agent/environment', () => ({
  agentEnvironment: () => ({
    sessionOptions: async () => ({
      appendSystemPrompt: [],
      customTools: [],
      shellPath: process.env.SHELL ?? 'bash',
      skillPaths: [],
      globalSkillDirs: [],
      disabledSkills: new Set(),
      disabledTools: [],
    }),
  }),
}));

import { hostPorts } from '../../../../src/core/ports';
import { live } from '../../../../src/core/agent/session/live';
import {
  newSession,
  openSession,
  runLocalSessionCommand,
} from '../../../../src/core/agent/session/commands';
import {
  askSession,
  invalidateSessions,
  emptyReply,
  OUTPUT_BUDGET_RETRIES,
  shutdownSessions,
} from '../../../../src/core/agent/session/run';
import { preloadPi } from '../../../../src/core/agent/session/store';
import { provideTestHostPorts } from '../../host-mock';
import { askInput, reply, startMockModel, stopMockModel } from '../../mock-model';

provideTestHostPorts({ database: () => state.db! });

let server: MockOpenAiServer;

beforeAll(async () => {
  const mock = await startMockModel();
  server = mock.server;
  state.provider = mock.provider;
  state.db = mock.db;
  await preloadPi();
});

afterAll(async () => {
  await shutdownSessions(1000);
  await stopMockModel({ server, db: state.db }, root);
});

it('模型请求失败自动重试时把重试状态推给界面，成功后清除', async () => {
  const id = (await newSession(null)).sessionId!;
  server.enqueue({ kind: 'status', status: 500 });
  server.enqueue(reply('恢复'));

  const chat = await askSession(id, askInput('继续'));

  const updates = vi
    .mocked(hostPorts().broadcaster.send)
    .mock.calls.filter(([channel]) => channel === 'agent:session-update')
    .map(([, payload]) => (payload as { chat: { retry?: { attempt: number } } }).chat.retry)
    .filter((retry) => retry !== undefined);
  expect(new Set(updates.map(({ attempt }) => attempt))).toEqual(new Set([1]));
  expect(chat.messages.at(-1)?.content).toBe('恢复');
  expect(chat.retry).toBeUndefined();
  const inspect = live.get(id)!.requestView!.inspect!;
  const report = await inspect({ context: 'attempts' });
  expect(JSON.parse(report.content[0]!.text)).toMatchObject({
    total: 2,
    failureRate: 0.5,
    items: [
      { outcome: 'stop', httpStatus: 200, firstOutputMs: expect.any(Number) },
      { outcome: 'error', httpStatus: 500, failure: 'provider_unavailable' },
    ],
  });
}, 30_000);

it.each([
  { status: 503, directive: 'false', reason: 'busy' },
  { status: 401, directive: 'true', reason: 'authentication failed' },
  { status: 429, directive: 'true', reason: 'insufficient_quota' },
])(
  'does not replay a terminal $status response or expose provider details',
  async ({ status, directive, reason }) => {
    const id = (await newSession(null)).sessionId!;
    const count = server.requests.length;
    server.enqueue({
      kind: 'status',
      status,
      headers: { 'x-should-retry': directive },
      json: { error: { message: reason + ' private-data' } },
    });
    const chat = await askSession(id, askInput('test'));
    expect(server.requests.length - count).toBe(1);
    expect(chat.messages.at(-1)?.interrupted).toBe(true);
    expect(JSON.stringify(chat.messages)).not.toContain('private-data');
  },
  15000,
);

it('accepts an explicit retry directive for an unclassified response', async () => {
  const id = (await newSession(null)).sessionId!;
  server.enqueue({
    kind: 'status',
    status: 409,
    headers: { 'X-Should-Retry': 'true', 'retry-after-ms': '1' },
  });
  server.enqueue(reply('ready'));
  expect((await askSession(id, askInput('test'))).messages.at(-1)?.content).toBe('ready');
}, 15000);

it('resets partial text and pending tool calls across a failed stream and reload', async () => {
  const id = (await newSession(null)).sessionId!;
  const count = server.requests.length;
  server.enqueue({
    kind: 'sse',
    frames: [
      mockFrames.textDelta('discarded-draft-abc'),
      mockFrames.toolCallDelta({
        index: 0,
        id: 'unfinished-tool-xyz',
        name: 'command',
        arguments: '{"cmd":',
      }),
      { data: { error: { message: 'unexpected EOF' } } },
    ],
  });
  server.enqueue(reply('recovered'));
  const chat = await askSession(id, askInput('test'));
  expect(server.requests.length - count).toBe(2);
  expect(JSON.stringify(server.requests.at(-1)?.body)).not.toMatch(
    /discarded-draft-abc|unfinished-tool-xyz/,
  );
  expect(chat.messages.map((message) => message.content)).toEqual(['test', 'recovered']);
  invalidateSessions();
  expect(openSession(id).messages).toEqual(chat.messages);
}, 15000);

it('模型请求最终失败时，轮次记录保留错误信息', async () => {
  const id = (await newSession(null)).sessionId!;
  server.enqueue({ kind: 'status', status: 400 });

  await askSession(id, askInput('继续'));

  expect(
    hostPorts()
      .database()
      .prepare('SELECT state, error FROM agent_turns WHERE session_id=?')
      .get(id),
  ).toMatchObject({ state: 'failed', error: expect.any(String) });
}, 30_000);

it('限流响应带 Retry-After 时按服务端要求的时间等待后重试', async () => {
  const id = (await newSession(null)).sessionId!;
  const times: number[] = [];
  const stop = server.onRequest(() => times.push(Date.now()));
  server.enqueue({ kind: 'status', status: 429, headers: { 'retry-after': '1' } });
  server.enqueue(reply('等到了'));

  const chat = await askSession(id, askInput('继续'));
  stop();

  expect(chat.messages.at(-1)?.content).toBe('等到了');
  const waited = times[1]! - times[0]!;
  expect(waited).toBeGreaterThanOrEqual(950);
  expect(waited).toBeLessThan(1900);
}, 30_000);

it('服务端要求的等待超过设置的上限时，按上限等待后重试', async () => {
  const preferences = state.db!.prepare(
    "INSERT OR REPLACE INTO workspace_settings VALUES ('session-preferences', ?)",
  );
  preferences.run(JSON.stringify({ retryAfterLimit: 1 }));
  const id = (await newSession(null)).sessionId!;
  const times: number[] = [];
  const stop = server.onRequest(() => times.push(Date.now()));
  server.enqueue({ kind: 'status', status: 429, headers: { 'retry-after': '60' } });
  server.enqueue(reply('按上限重试'));

  const chat = await askSession(id, askInput('继续'));
  stop();
  preferences.run('{}');

  expect(chat.messages.at(-1)?.content).toBe('按上限重试');
  const waited = times[1]! - times[0]!;
  expect(waited).toBeGreaterThanOrEqual(950);
  expect(waited).toBeLessThan(1900);
}, 30_000);

it('限流响应只在正文里给出等待时间时，按正文等待后重试', async () => {
  const id = (await newSession(null)).sessionId!;
  const times: number[] = [];
  const stop = server.onRequest(() => times.push(Date.now()));
  server.enqueue({
    kind: 'status',
    status: 429,
    json: { error: { message: 'Rate limit reached. Please try again in 3s.', type: 'requests' } },
  });
  server.enqueue(reply('等到了'));

  const chat = await askSession(id, askInput('继续'));
  stop();

  expect(chat.messages.at(-1)?.content).toBe('等到了');
  const waited = times[1]! - times[0]!;
  expect(waited).toBeGreaterThanOrEqual(2900);
  expect(waited).toBeLessThan(6000);
}, 30_000);

it('同一调用反复得到相同结果时先提醒，第五次拦下并以失败结束本轮', async () => {
  const id = (await newSession(null)).sessionId!;
  const start = server.requests.length;
  for (let index = 0; index < 5; index += 1)
    server.enqueue({
      kind: 'sse',
      frames: [
        mockFrames.toolCallDelta({
          index: 0,
          id: `loop-${index}`,
          name: 'ls',
          arguments: '{"path":"."}',
        }),
        mockFrames.finishFrame('tool_calls'),
      ],
    });

  const chat = await askSession(id, askInput('列一下目录'));

  expect(server.requests).toHaveLength(start + 5);
  expect(chat.messages.at(-1)).toMatchObject({ interrupted: true });
  expect(chat.messages.at(-1)?.parts?.at(-1)).toEqual({
    type: 'text',
    text: expect.stringMatching(/^本次执行中断：ls 连续 5 次/),
  });
  expect(JSON.stringify(server.requests[start + 2]?.body)).not.toContain('[runaway guard]');
  expect(JSON.stringify(server.requests[start + 3]?.body)).toContain('[runaway guard]');
  expect(
    hostPorts()
      .database()
      .prepare('SELECT state, error FROM agent_turns WHERE session_id=?')
      .get(id),
  ).toMatchObject({ state: 'failed', error: expect.stringContaining('ls 连续 5 次') });
}, 30_000);

it('推理耗尽输出预算而没有回答时，同一轮自动续跑', async () => {
  const id = (await newSession(null)).sessionId!;
  const start = server.requests.length;
  server.enqueue({
    kind: 'sse',
    frames: [
      mockFrames.reasoningDelta('还在想'),
      mockFrames.finishFrame('length'),
      mockFrames.usageFrame(10, 32_000),
    ],
  });
  server.enqueue(reply('答案'));

  const chat = await askSession(id, askInput('问题'));

  expect(server.requests).toHaveLength(start + 2);
  expect(JSON.stringify(server.requests[start + 1]?.body)).toContain('whole output budget');
  expect(chat.messages.at(-1)?.content).toBe('答案');
}, 30_000);

it('自动压缩缩短历史后仍识别本轮推理耗尽并续跑', async () => {
  const id = (await newSession(null)).sessionId!;
  server.enqueue(reply('先回答'));
  await askSession(id, askInput('先问'));
  await runLocalSessionCommand(id, 'autocompact', '1k');
  const start = server.requests.length;
  try {
    server.enqueue({
      kind: 'sse',
      frames: [
        mockFrames.reasoningDelta(
          Array.from(
            { length: 300 },
            (_, index) => `Reasoning step ${index}: check the state. `,
          ).join(''),
        ),
        mockFrames.finishFrame('length'),
        mockFrames.usageFrame(3000, 32_000),
      ],
    });
    server.enqueue(reply('摘要'));
    server.enqueue(reply('当前轮摘要'));
    server.enqueue(reply('答案'));

    const chat = await askSession(id, askInput('问题'));

    expect(chat.messages.at(-1)?.content).toBe('答案');
    expect(server.requests).toHaveLength(start + 4);
  } finally {
    await runLocalSessionCommand(id, 'autocompact', 'auto');
  }
}, 30_000);

it('续写达到上限仍只有推理时，本轮以失败结束并说明原因', async () => {
  const id = (await newSession(null)).sessionId!;
  const start = server.requests.length;
  for (let index = 0; index <= OUTPUT_BUDGET_RETRIES; index += 1)
    server.enqueue({
      kind: 'sse',
      frames: [
        mockFrames.reasoningDelta('还在想'),
        mockFrames.finishFrame('length'),
        mockFrames.usageFrame(10, 32_000),
      ],
    });

  const chat = await askSession(id, askInput('问题'));

  expect(server.requests).toHaveLength(start + OUTPUT_BUDGET_RETRIES + 1);
  expect(chat.messages).toHaveLength(2);
  expect(chat.messages.at(-1)).toMatchObject({ interrupted: true });
  expect(chat.messages.at(-1)?.parts?.at(-1)).toEqual({
    type: 'text',
    text: expect.stringContaining('仍把输出额度全部用在推理上'),
  });
  expect(
    hostPorts()
      .database()
      .prepare('SELECT state, error FROM agent_turns WHERE session_id=?')
      .get(id),
  ).toMatchObject({
    state: 'failed',
    error: expect.stringContaining('仍把输出额度全部用在推理上'),
  });
}, 30_000);

it('模型对工具结果给出空回复时，追问一次后拿到回答', async () => {
  const id = (await newSession(null)).sessionId!;
  const start = server.requests.length;
  server.enqueue({
    kind: 'sse',
    frames: [
      mockFrames.toolCallDelta({ index: 0, id: 'ls-empty', name: 'ls', arguments: '{"path":"."}' }),
      mockFrames.finishFrame('tool_calls'),
    ],
  });
  server.enqueue({ kind: 'sse', frames: [mockFrames.finishFrame('stop')] });
  server.enqueue(reply('结论'));

  const chat = await askSession(id, askInput('列一下目录'));

  expect(server.requests).toHaveLength(start + 3);
  expect(JSON.stringify(server.requests[start + 2]?.body)).toContain('previous response was empty');
  expect(chat.messages.at(-1)?.content).toBe('结论');
}, 30_000);

it('模型连续两次空回复时本轮以失败结束并说明原因', async () => {
  const id = (await newSession(null)).sessionId!;
  const start = server.requests.length;
  for (let index = 0; index < 2; index += 1)
    server.enqueue({ kind: 'sse', frames: [mockFrames.finishFrame('stop')] });

  const chat = await askSession(id, askInput('问题'));

  expect(server.requests).toHaveLength(start + 2);
  expect(chat.messages.at(-1)).toMatchObject({ interrupted: true });
  expect(chat.messages.at(-1)?.parts?.at(-1)).toEqual({
    type: 'text',
    text: expect.stringContaining('空回复'),
  });
  expect(
    hostPorts()
      .database()
      .prepare('SELECT state, error FROM agent_turns WHERE session_id=?')
      .get(id),
  ).toMatchObject({ state: 'failed', error: expect.stringContaining('空回复') });
}, 30_000);

it('counts a tokenized empty end of turn from Messages and Responses as a final reply', () => {
  const message = (api: AssistantMessage['api'], input: number): AssistantMessage => ({
    role: 'assistant',
    api,
    provider: 'p',
    model: 'm',
    content: [],
    stopReason: 'stop',
    timestamp: 1,
    usage: {
      input,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: input,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  });
  expect(emptyReply(message('anthropic-messages', 12))).toBe(false);
  expect(emptyReply(message('openai-responses', 12))).toBe(false);
  expect(emptyReply(message('openai-completions', 12))).toBe(true);
  expect(emptyReply(message('anthropic-messages', 0))).toBe(true);
});

it('routes compaction to the configured model without changing the conversation model', async () => {
  const provider = state.provider!;
  state.provider = { ...provider, models: [...provider.models, 'summary-model'] };
  const id = (await newSession(null)).sessionId!;
  try {
    await runLocalSessionCommand(id, 'autocompact', 'model summary-model');
    for (const text of ['one', 'two']) {
      server.enqueue(reply(text));
      await askSession(id, askInput(text));
    }
    const session = live.get(id)!.session;
    vi.spyOn(session.settingsManager, 'getCompactionKeepRecentTokens').mockReturnValue(1);
    server.enqueue(reply('checkpoint'));
    server.enqueue(reply('recent turn'));
    await session.compact();
    expect(server.requests.at(-1)?.body).toMatchObject({ model: 'summary-model' });
    expect(session.model?.id).toBe('mock-model');
  } finally {
    await runLocalSessionCommand(id, 'autocompact', 'model auto');
    state.provider = provider;
  }
}, 20000);

it('retains checkpoints on summary model failure and waits for new content after a large summary', async () => {
  const provider = state.provider!;
  state.provider = { ...provider, models: [...provider.models, 'summary-model'] };
  const id = (await newSession(null)).sessionId!;
  try {
    await runLocalSessionCommand(id, 'autocompact', 'model summary-model');
    server.enqueue({
      kind: 'sse',
      frames: [
        mockFrames.toolCallDelta({
          index: 0,
          id: 'artifact',
          name: 'read',
          arguments: JSON.stringify({ path: 'report.md' }),
        }),
        mockFrames.finishFrame('tool_calls'),
      ],
    });
    server.enqueue(reply('one'));
    await askSession(id, askInput('one'));
    server.enqueue(reply('two'));
    await askSession(id, askInput('two'));
    const session = live.get(id)!.session;
    vi.spyOn(session.settingsManager, 'getCompactionKeepRecentTokens').mockReturnValue(1);
    server.enqueue({ kind: 'status', status: 400 });
    server.enqueue(reply(Array.from({ length: 500 }, (_, i) => 'summary ' + i).join(' ')));
    server.enqueue(reply('tail'));
    await session.compact();
    expect(server.requests.at(-1)?.body).toMatchObject({ model: 'mock-model' });
    await runLocalSessionCommand(id, 'autocompact', '1k');
    const start = server.requests.length;
    for (const text of ['three', 'four']) {
      server.enqueue({
        kind: 'sse',
        frames: [
          mockFrames.textDelta(text),
          mockFrames.finishFrame('stop'),
          mockFrames.usageFrame(3000, 1),
        ],
      });
      await askSession(id, askInput(text));
    }
    expect(server.requests).toHaveLength(start + 2);
    expect(JSON.stringify(server.requests.at(-1)?.body)).toContain('report.md');
  } finally {
    await runLocalSessionCommand(id, 'autocompact', 'auto');
    await runLocalSessionCommand(id, 'autocompact', 'model auto');
    state.provider = provider;
  }
}, 20000);

it.each(['http error', 'blank response', 'truncated response', 'tool call'])(
  'recovers from a summary %s using local history without another model call',
  async (failure) => {
    const id = (await newSession(null)).sessionId!;
    try {
      server.enqueue(reply('first reply'));
      await askSession(id, askInput('original task'));
      server.enqueue({
        kind: 'sse',
        frames: [
          mockFrames.textDelta('successful work'),
          mockFrames.finishFrame('stop'),
          mockFrames.usageFrame(3000, 1),
        ],
      });
      await askSession(id, askInput('recent step'));
      const session = live.get(id)!.session;
      vi.spyOn(session.settingsManager, 'getCompactionKeepRecentTokens').mockReturnValue(1);
      await runLocalSessionCommand(id, 'autocompact', '1k');
      const start = server.requests.length;
      const partial = 'uncommitted-summary-fragment';
      if (failure === 'http error') server.enqueue({ kind: 'status', status: 400 });
      else if (failure === 'blank response') server.enqueue(reply('  \n  '));
      else
        server.enqueue({
          kind: 'sse',
          frames: [
            mockFrames.textDelta(partial),
            ...(failure === 'tool call'
              ? [
                  mockFrames.toolCallDelta({
                    index: 0,
                    id: 'summary-call',
                    name: 'read',
                    arguments: JSON.stringify({ path: 'never-read.md' }),
                  }),
                ]
              : []),
            mockFrames.finishFrame(failure === 'tool call' ? 'tool_calls' : 'length'),
          ],
        });
      server.enqueue(reply('resumed'));
      const result = await askSession(id, askInput('continue'));
      expect(result.messages.at(-1)?.content).toBe('resumed');
      const compacted = session.sessionManager
        .getBranch()
        .findLast((entry) => entry.type === 'compaction');
      expect(compacted).toMatchObject({
        type: 'compaction',
        details: { trim: { request: 'recent step' } },
      });
      expect(server.requests).toHaveLength(start + 2);
      expect(JSON.stringify(compacted)).not.toContain(partial);
      expect(JSON.stringify(server.requests.at(-1)?.body)).not.toContain(partial);
    } finally {
      await runLocalSessionCommand(id, 'autocompact', 'auto');
    }
  },
  20000,
);

it('uses a local checkpoint after automatic summarization fails during a turn', async () => {
  const id = (await newSession(null)).sessionId!;
  server.enqueue({
    kind: 'sse',
    frames: [
      mockFrames.textDelta('prior response'),
      mockFrames.finishFrame('stop'),
      mockFrames.usageFrame(100, 1),
    ],
  });
  await askSession(id, askInput('prior request'));
  const session = live.get(id)!.session;
  vi.spyOn(session.settingsManager, 'getCompactionKeepRecentTokens').mockReturnValue(1);
  const events: unknown[] = [];
  const unsubscribe = session.subscribe((event) => {
    if (event.type === 'compaction_end')
      events.push({
        reason: event.reason,
        aborted: event.aborted,
        recorded: Boolean(event.result),
      });
  });
  await runLocalSessionCommand(id, 'autocompact', '1k');
  try {
    const start = server.requests.length;
    server.enqueue({
      kind: 'sse',
      frames: [
        mockFrames.textDelta('completed work'),
        mockFrames.finishFrame('stop'),
        mockFrames.usageFrame(3000, 1),
      ],
    });
    server.enqueue({ kind: 'status', status: 400 });
    const chat = await askSession(id, askInput('keep this instruction'));
    expect(chat.messages.at(-1)?.content).toBe('completed work');
    expect(events).toEqual([{ reason: 'threshold', aborted: false, recorded: true }]);
    expect(server.requests).toHaveLength(start + 2);
    expect(
      session.sessionManager.getBranch().findLast((item) => item.type === 'compaction'),
    ).toMatchObject({ details: { trim: { request: 'keep this instruction' } } });
  } finally {
    unsubscribe();
    await runLocalSessionCommand(id, 'autocompact', 'auto');
  }
}, 20000);

it('compares actual provider request prefixes across successful session turns without publishing contents', async () => {
  const id = (await newSession(null)).sessionId!;
  const attempts = channel('nisyro.agent.model.attempt');
  const events: unknown[] = [];
  const collect = (value: unknown) => {
    events.push(value);
  };
  attempts.subscribe(collect);
  try {
    server.enqueue(reply('sensitive-provider-answer'));
    server.enqueue(reply('sensitive-follow-up'));
    await askSession(id, askInput('sensitive-first-message'));
    await askSession(id, askInput('sensitive-next-message'));
    expect(events).toMatchObject([
      { prefix: { relation: 'initial' } },
      { prefix: { relation: 'append', sharedMessages: expect.any(Number) } },
    ]);
    expect(JSON.stringify(events)).not.toContain('sensitive-');
    const report = await live.get(id)!.requestView!.inspect!({ context: 'attempts' });
    expect(report.content[0]!.text).not.toContain('sensitive-');
  } finally {
    attempts.unsubscribe(collect);
  }
}, 30000);
