import { mkdtempSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { StoredLlmProvider } from '../../../../src/core/agent/model/llm-config';
import { mockFrames, type MockOpenAiServer, type RecordedRequest } from '../mock-openai-server';

const root = mkdtempSync(join(tmpdir(), 'nisyro-steer-'));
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
import {
  newSession,
  openSession,
  runSessionCommand,
} from '../../../../src/core/agent/session/commands';
import {
  askSession,
  cancelRun,
  resumeRun,
  invalidateSessions,
  shutdownSessions,
  ensureLive,
  hasLiveSessions,
  sessionOpening,
} from '../../../../src/core/agent/session/run';
import { takeRestoredInput, withdrawQueued } from '../../../../src/core/agent/session/input-queue';
import { addPendingInput } from '../../../../src/core/agent/session/inputs';
import { preloadPi } from '../../../../src/core/agent/session/store';
import { readChatAttachment, stageChatMedia } from '../../../../src/core/agent/files/media';
import { provideTestHostPorts } from '../../host-mock';
import { askInput as input, reply, startMockModel, stopMockModel } from '../../mock-model';
import {
  CHAT_TOKEN_CHARACTER,
  type ChatTokenPosition,
} from '../../../../src/core/protocol/chat-input';

provideTestHostPorts({ database: () => state.db! });

const contents = (id: string) => openSession(id).messages.map((message) => message.content);
const pendingCount = (id: string) =>
  (
    state
      .db!.prepare('SELECT COUNT(*) AS pending FROM agent_inputs WHERE session_id=?')
      .get(id) as {
      pending: number;
    }
  ).pending;
const userTurns = (id: string) =>
  openSession(id)
    .messages.filter((message) => message.role === 'user')
    .map(({ content, turnId }) => ({ content, turnId }));
const lastRequest = () => JSON.stringify(server.requests.at(-1)?.body);
const nextRequest = () =>
  new Promise<RecordedRequest>((resolve) => {
    const stop = server.onRequest((request) => {
      stop();
      resolve(request);
    });
  });

it('delivers steering once while waiting for first output and keeps the transcript free of placeholders', async () => {
  const id = (await newSession(null)).sessionId!;
  const count = server.requests.length;
  const delayed = reply('obsolete');
  server.enqueue({
    ...delayed,
    frames: delayed.frames.map((frame, index) =>
      index === 0 ? { ...frame, delayMs: 3500 } : frame,
    ),
  });
  server.enqueue(reply('corrected'));
  const started = nextRequest();
  const turn = askSession(id, input('original'));
  await started;
  await askSession(id, input('correction'));
  await turn;
  expect(server.requests.length - count).toBe(2);
  expect(contents(id)).toEqual(['original', 'correction', 'corrected']);
  expect(lastRequest().match(/correction/g)).toHaveLength(1);
  expect(pendingCount(id)).toBe(0);
  invalidateSessions();
  expect(contents(id)).toEqual(['original', 'correction', 'corrected']);
}, 15000);

it('recovers the direction of an unfinished tool call before any answer text', async () => {
  const id = (await newSession(null)).sessionId!;
  const entry = await ensureLive(id);
  server.enqueue({
    kind: 'sse',
    frames: [
      mockFrames.reasoningDelta('investigate-scheduler'),
      mockFrames.toolCallDelta({
        index: 0,
        id: 'incomplete-123',
        name: 'read',
        arguments: '{"path":"scheduler.ts"',
      }),
      { ...mockFrames.finishFrame('tool_calls'), delayMs: 5000 },
    ],
  });
  server.enqueue(reply('updated'));
  const turn = askSession(id, input('original'));
  await vi.waitFor(() =>
    expect(entry.session.state.streamingMessage).toMatchObject({
      content: [{ type: 'thinking' }, { type: 'toolCall' }],
    }),
  );
  await askSession(id, input('correction'));
  await turn;
  expect(contents(id)).toEqual(['original', 'correction', 'updated']);
  expect(lastRequest()).toContain('investigate-scheduler');
  expect(lastRequest()).toContain('scheduler.ts');
  expect(lastRequest()).not.toContain('incomplete-123');
}, 15000);

it('replaces a streamed draft with one response to all pending corrections', async () => {
  const id = (await newSession(null)).sessionId!;
  const count = server.requests.length;
  server.enqueue(reply('xyz', 5000));
  server.enqueue(reply('updated'));
  const session = (await ensureLive(id)).session;
  const turn = askSession(id, input('original'));
  await vi.waitFor(() =>
    expect(session.state.streamingMessage).toMatchObject({ content: [{ text: 'x' }] }),
  );
  await askSession(id, input('first change'));
  await askSession(id, input('second change'));
  await turn;
  expect(server.requests.length - count).toBe(2);
  expect(contents(id)).toEqual(['original', 'first change', 'second change', 'updated']);
  expect(lastRequest().match(/first change|second change/g)).toEqual([
    'first change',
    'second change',
  ]);
  expect(pendingCount(id)).toBe(0);
  invalidateSessions();
  expect(contents(id)).toEqual(['original', 'first change', 'second change', 'updated']);
}, 15000);

async function startSlowTurn(id: string) {
  server.enqueue(reply('first', 500));
  const started = nextRequest();
  const turn = askSession(id, input('先做 A'));
  await started;
  return { turn };
}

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

it('目标在普通回复后继续，模型确认完成后停止，重开会话仍可查看和清除', async () => {
  const id = (await newSession(null)).sessionId!;
  const start = server.requests.length;
  server.enqueue({
    kind: 'sse',
    frames: [
      mockFrames.toolCallDelta({
        index: 0,
        id: 'early',
        name: 'update_goal',
        arguments: '{"status":"complete"}',
      }),
      mockFrames.toolCallDelta({
        index: 1,
        id: 'inspect',
        name: 'get_goal',
        arguments: '{"includeActivity":true}',
      }),
      mockFrames.finishFrame('tool_calls'),
    ],
  });
  server.enqueue(reply('还要验证'));
  server.enqueue({
    kind: 'sse',
    frames: [
      mockFrames.toolCallDelta({
        index: 0,
        id: 'done',
        name: 'update_goal',
        arguments: '{"status":"complete"}',
      }),
      mockFrames.finishFrame('tool_calls'),
    ],
  });
  server.enqueue(reply('验证通过'));
  const result = await runSessionCommand(id, 'goal', '验证报告');
  expect(JSON.stringify(server.requests[start]?.body)).toContain('goal_objective');
  expect(result.goal).toMatchObject({ status: 'complete', rounds: 2, objective: '验证报告' });
  expect(userTurns(id).map(({ content }) => content)).toEqual(['验证报告']);
  expect(result.messages.map(({ role }) => role)).toEqual(['user', 'assistant']);
  expect(
    result.messages[1]?.parts?.filter((part) => part.type === 'text').map((part) => part.text),
  ).toEqual(['还要验证', '验证通过']);
  expect(server.requests).toHaveLength(start + 4);
  const tools = (
    server.requests[start + 1]!.body as { messages: { tool_call_id?: string; content: string }[] }
  ).messages;
  expect(
    JSON.parse(tools.find((message) => message.tool_call_id === 'inspect')!.content),
  ).toMatchObject({
    status: 'active',
    rounds: 1,
    activity: { counts: { ok: 0, error: 0, unfinished: 0 }, runningTasks: [] },
  });
  invalidateSessions();
  expect((await runSessionCommand(id, 'goal', '')).goal).toEqual(result.goal);
  await runSessionCommand(id, 'goal', 'clear');
  invalidateSessions();
  expect(openSession(id).goal).toBeUndefined();
}, 30_000);

it('暂停中断当前目标，编辑不会触发请求，继续沿用已消耗轮次', async () => {
  const id = (await newSession(null)).sessionId!;
  server.enqueue(reply('running', 500));
  const started = nextRequest();
  const running = runSessionCommand(id, 'goal', '检查 A');
  await started;
  await runSessionCommand(id, 'goal', 'pause');
  expect((await running).goal?.status).toBe('paused');
  await expect(runSessionCommand(id, 'goal', '检查 B')).rejects.toThrow();
  const edited = await runSessionCommand(id, 'goal', '编辑 检查 B');
  expect(edited.goal).toMatchObject({ status: 'paused', objective: '检查 B', rounds: 1 });
  server.enqueue({
    kind: 'sse',
    frames: [
      mockFrames.toolCallDelta({
        index: 0,
        id: 'observe-0',
        name: 'update_goal',
        arguments: JSON.stringify({
          status: 'active',
          blockerKey: 'missing-data',
          reason: 'checked 0',
        }),
      }),
      mockFrames.finishFrame('tool_calls'),
    ],
  });
  server.enqueue(reply('未找到数据'));
  server.enqueue({
    kind: 'sse',
    frames: [
      mockFrames.toolCallDelta({
        index: 0,
        id: 'observe-1',
        name: 'update_goal',
        arguments: JSON.stringify({
          status: 'active',
          blockerKey: 'missing-data',
          reason: 'checked 1',
        }),
      }),
      mockFrames.finishFrame('tool_calls'),
    ],
  });
  server.enqueue(reply('再次确认缺少数据'));
  server.enqueue({
    kind: 'sse',
    frames: [
      mockFrames.toolCallDelta({
        index: 0,
        id: 'blocked',
        name: 'update_goal',
        arguments: '{"status":"blocked","blockerKey":"missing-data","reason":"missing data"}',
      }),
      mockFrames.finishFrame('tool_calls'),
    ],
  });
  server.enqueue(reply('缺少数据'));
  const resumed = await runSessionCommand(id, 'goal', 'resume');
  expect(resumed.goal).toMatchObject({ status: 'blocked', reason: 'missing data', rounds: 4 });
  expect(resumed.messages.map(({ role }) => role)).toEqual(['user', 'assistant']);
  expect(resumed.messages[1]?.turnId).toBe(resumed.messages[0]!.turnId);
  expect(resumed.messages[1]?.stopped).toBeFalsy();
  invalidateSessions();
  expect(openSession(id).messages).toEqual(resumed.messages);
}, 30_000);

it('目标运行中编辑与继续隐式生效，插入的用户消息在同一轮正常显示', async () => {
  const id = (await newSession(null)).sessionId!;
  server.enqueue({
    kind: 'sse',
    frames: [
      mockFrames.toolCallDelta({
        index: 0,
        id: 'old',
        name: 'update_goal',
        arguments: '{"status":"complete"}',
      }),
      { ...mockFrames.finishFrame('tool_calls'), delayMs: 500 },
    ],
  });
  const started = nextRequest();
  const running = runSessionCommand(id, 'goal', '检查 A');
  await started;
  await runSessionCommand(id, 'goal', 'edit 检查 B');
  server.enqueue(reply('按补充要求检查', 500));
  const inserted = nextRequest();
  await askSession(id, input('也检查 C'));
  const request = await inserted;
  expect(JSON.stringify(request.body)).toContain('检查 B');
  expect(openSession(id).goal?.status).toBe('active');
  expect(userTurns(id).map(({ content }) => content)).toEqual(['检查 A', '也检查 C']);
  await runSessionCommand(id, 'goal', 'pause');
  await running;
  const { turn } = await startSlowTurn(id);
  const resumed = await runSessionCommand(id, 'goal', 'resume');
  expect(resumed.goal?.status).toBe('active');
  expect(resumed.queued).toEqual([]);
  await runSessionCommand(id, 'goal', 'clear');
  const result = await turn;
  expect(result.goal).toBeUndefined();
  expect(userTurns(id).map(({ content }) => content)).toEqual(['检查 A', '也检查 C', '先做 A']);
  expect(new Set(result.messages.map(({ turnId }) => turnId)).size).toBe(1);
}, 30_000);

it('pausing a goal after a steering message still delivers the queued message', async () => {
  const id = (await newSession(null)).sessionId!;
  server.enqueue(reply('目标运行中', 500));
  const started = nextRequest();
  const running = runSessionCommand(id, 'goal', '检查 A');
  await started;
  server.enqueue(reply('也处理了 B'));
  const queued = await askSession(id, input('也处理 B'));
  expect(queued.queued).toEqual(['也处理 B']);

  await runSessionCommand(id, 'goal', 'pause');
  await running;

  await vi.waitFor(() => {
    expect(userTurns(id).map(({ content }) => content)).toContain('也处理 B');
    expect(openSession(id).goal?.status).toBe('paused');
    expect(pendingCount(id)).toBe(0);
  });
}, 30_000);

it('运行中发送的消息插进本轮：当前回复结束后送达模型，沿用本轮 turnId，附件到轮末才释放', async () => {
  const id = (await newSession(null)).sessionId!;
  const note = stageChatMedia('note.txt', Buffer.from('附件内容'));
  const { turn: first } = await startSlowTurn(id);
  server.enqueue(reply('second'));
  const text = `${CHAT_TOKEN_CHARACTER} ${CHAT_TOKEN_CHARACTER} 顺便做 B`;
  const tokens: ChatTokenPosition[] = [
    { at: 0, token: { kind: 'skill', name: 'docx', origin: 'builtin' } },
    {
      at: 2,
      token: {
        kind: 'connector',
        provider: 'composio',
        name: 'Google Docs',
        slug: 'googledocs',
        logo: 'https://example.com/docs.svg',
      },
    },
  ];
  const steered = await askSession(id, { ...input(text, [note.id]), tokens });
  expect(steered.running).toBe(true);
  expect(steered.queued).toEqual(['docx Google Docs 顺便做 B']);
  await first;

  expect(contents(id)).toEqual(['先做 A', 'first', text, 'second']);
  expect(openSession(id).messages[2]?.tokens).toEqual(tokens);
  const [asked, inserted] = userTurns(id);
  expect(inserted!.turnId).toBe(asked!.turnId);
  expect(lastRequest()).toContain('顺便做 B');
  expect(lastRequest()).toContain('Use the docx skill.');
  expect(lastRequest()).toContain('Composio toolset googledocs');
  expect(lastRequest()).not.toContain('https://example.com/docs.svg');
  expect(lastRequest()).toContain(
    JSON.stringify(join(openSession(id).cwd!, 'uploads', 'note.txt')).slice(1, -1),
  );
  expect(lastRequest()).not.toContain('附件内容');
  expect(openSession(id).queued).toEqual([]);
  expect(() => readChatAttachment(note.id)).toThrow();
  expect(pendingCount(id)).toBe(0);
}, 30_000);

it('停止后可在原轮次继续，重开会话也不会新增用户消息或重复执行', async () => {
  const id = (await newSession(null)).sessionId!;
  const { session } = await ensureLive(id);
  server.enqueue({
    kind: 'sse',
    frames: [
      mockFrames.textDelta('first part'),
      { ...mockFrames.finishFrame('stop'), delayMs: 5000 },
    ],
  });
  const turn = askSession(id, input('先做 A'));
  await vi.waitFor(() =>
    expect(session.state.streamingMessage).toMatchObject({ content: [{ text: 'first part' }] }),
  );
  cancelRun(id);
  const stopped = await turn;
  const resumeId = stopped.resumeId!;
  expect(resumeId).toBeTruthy();
  const users = userTurns(id);
  invalidateSessions();
  expect(openSession(id).resumeId).toBe(resumeId);
  const count = server.requests.length;
  server.enqueue(reply('finished'));
  const resumed = resumeRun(id, resumeId);
  await expect(resumeRun(id, resumeId)).rejects.toThrow();
  const result = await resumed;
  expect(result.resumeId).toBeUndefined();
  expect(result.messages.at(-1)?.content).toContain('finished');
  expect(result.messages.at(-1)?.stopped).toBeFalsy();
  expect(result.messages.at(-1)?.turnId).toBe(users[0]!.turnId);
  expect(userTurns(id)).toEqual(users);
  expect(lastRequest()).toContain('先做 A');
  expect(lastRequest()).toContain('first part');
  await expect(resumeRun(id, resumeId)).rejects.toThrow();
  expect(server.requests).toHaveLength(count + 1);
}, 30_000);

it('停止目标后从发送键继续，沿用目标的轮次和预算', async () => {
  const id = (await newSession(null)).sessionId!;
  server.enqueue(reply('partial', 5000));
  const started = nextRequest();
  const turn = runSessionCommand(id, 'goal', '--requests 2 inspect');
  await started;
  cancelRun(id);
  const stopped = await turn;
  expect(stopped.goal?.status).toBe('paused');
  expect(stopped.resumeId).toBeTruthy();
  server.enqueue(reply('done'));
  const resumed = await resumeRun(id, stopped.resumeId!);
  expect(resumed.goal).toMatchObject({ status: 'blocked', rounds: 2 });
  expect(resumed.resumeId).toBeUndefined();
  expect(userTurns(id)).toHaveLength(1);
}, 30_000);

it('停止时还没送达的插队消息连同附件、评论交回输入框，不发给模型', async () => {
  const id = (await newSession(null)).sessionId!;
  const note = stageChatMedia('note.txt', Buffer.from('附件内容'));
  const comments = [{ quote: '原文', comment: '改一下' }];
  const { turn: first } = await startSlowTurn(id);
  const text = `${CHAT_TOKEN_CHARACTER} 顺便做 B`;
  const tokens: ChatTokenPosition[] = [
    { at: 0, token: { kind: 'skill', name: 'docx', origin: 'builtin' } },
  ];
  await askSession(id, { ...input(text, [note.id]), comments, tokens });

  expect(cancelRun(id)).toEqual({
    text,
    tokens,
    comments,
    attachments: [
      { id: note.id, name: 'note.txt', size: note.size, kind: 'attachment', previewUrl: null },
    ],
  });
  await first;

  expect(userTurns(id).map(({ content }) => content)).toEqual(['先做 A']);
  expect(openSession(id).queued).toEqual([]);
  expect(lastRequest()).not.toContain('顺便做 B');
  expect(readChatAttachment(note.id).name).toBe('note.txt');
  expect(pendingCount(id)).toBe(0);
}, 30_000);

it('撤回插队消息后本轮照常答完', async () => {
  const id = (await newSession(null)).sessionId!;
  const { turn: first } = await startSlowTurn(id);
  await askSession(id, input('顺便做 B'));
  await askSession(id, input('再做 C'));

  expect(withdrawQueued(id)).toEqual({ text: '顺便做 B\n\n再做 C', comments: [], attachments: [] });
  expect(withdrawQueued(id)).toBeNull();
  await first;

  expect(contents(id)).toEqual(['先做 A', 'first']);
  expect(pendingCount(id)).toBe(0);
}, 30_000);

it('插队消息在送达前落库，模型消费后清除', async () => {
  const id = (await newSession(null)).sessionId!;
  const { turn: first } = await startSlowTurn(id);
  server.enqueue(reply('second'));
  await askSession(id, input('顺便做 B'));

  expect(pendingCount(id)).toBe(1);
  expect(takeRestoredInput(id)).toBeNull();

  await first;
  expect(pendingCount(id)).toBe(0);
}, 30_000);

it('重开时按输入编号排除已送达消息，保留同文的新请求和排队顺序', async () => {
  const id = (await newSession(null)).sessionId!;
  const delivered = randomUUID();
  server.enqueue(reply('完成'));
  await askSession(id, input('再试一次'), delivered);
  invalidateSessions();
  addPendingInput(id, { id: delivered, input: input('再试一次') });
  addPendingInput(id, { id: randomUUID(), input: input('先检查') });
  addPendingInput(id, { id: randomUUID(), input: input('再试一次') });

  expect(takeRestoredInput(id)).toEqual({
    text: '先检查\n\n再试一次',
    comments: [],
    attachments: [],
  });
  expect(takeRestoredInput(id)).toBeNull();
  expect(pendingCount(id)).toBe(0);
});

it('未送达的插队消息在重开时交回输入框，只交一次', async () => {
  const id = (await newSession(null)).sessionId!;
  const note = stageChatMedia('note.txt', Buffer.from('附件内容'));
  const comments = [{ quote: '原文', comment: '改一下' }];
  addPendingInput(id, {
    id: randomUUID(),
    input: { text: '顺便做 B', attachments: [note.id], context: [], comments },
  });

  expect(takeRestoredInput(id)).toEqual({
    text: '顺便做 B',
    comments,
    attachments: [
      { id: note.id, name: 'note.txt', size: note.size, kind: 'attachment', previewUrl: null },
    ],
  });
  expect(takeRestoredInput(id)).toBeNull();
  expect(pendingCount(id)).toBe(0);
});

it('退出时停止本轮，不把未送达的插队消息重新发给模型', async () => {
  const id = (await newSession(null)).sessionId!;
  const { turn: first } = await startSlowTurn(id);
  await askSession(id, input('顺便做 B'));
  const requests = server.requests.length;

  await shutdownSessions(1000);
  await first;

  expect(server.requests.length).toBe(requests);
  expect(pendingCount(id)).toBe(1);
}, 30_000);

it('drains pending session creation on shutdown and admits a fresh session after cleanup', async () => {
  await shutdownSessions(1000);
  const id = (await newSession(null)).sessionId!;
  const started = ensureLive(id);
  expect(sessionOpening(id)).toBe(true);
  expect(hasLiveSessions()).toBe(true);
  const closing = shutdownSessions(1000);
  const repeated = shutdownSessions(1000);
  await Promise.all([
    expect(started).rejects.toMatchObject({ name: 'AbortError' }),
    expect(ensureLive(id)).rejects.toThrow(),
    closing,
    repeated,
  ]);
  expect(hasLiveSessions()).toBe(false);
  const reopened = await ensureLive(id);
  expect(await ensureLive(id)).toBe(reopened);
});
