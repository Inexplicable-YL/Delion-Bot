import { stopForegroundSubagent, taskTool } from '../../../../src/core/agent/tasks/subagent';
import { invalidateSessions } from '../../../../src/core/agent/session/run';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { SubagentDetails } from '../../../../src/core/protocol/agent';
import type { StoredLlmProvider } from '../../../../src/core/agent/model/llm-config';
import { mockFrames, type MockOpenAiServer, type RecordedRequest } from '../mock-openai-server';

const root = mkdtempSync(join(tmpdir(), 'nisyro-subagent-'));
const state = vi.hoisted(() => ({
  db: null as Database.Database | null,
  provider: null as StoredLlmProvider | null,
}));
const fakeWrite = vi.hoisted(() => ({
  execute: vi.fn(async () => ({
    content: [{ type: 'text', text: 'written' }],
    details: undefined,
  })),
}));
vi.mock('electron', () => ({
  app: { getPath: () => root },
}));
vi.mock('../../../../src/core/agent/model/providers', () => ({
  llmProviders: () => (state.provider ? [state.provider] : []),
  usableLlmProviders: () => (state.provider ? [state.provider] : []),
}));
vi.mock('../../../../src/core/agent/environment', () => ({
  agentEnvironment: () => ({
    sessionOptions: async () => ({
      appendSystemPrompt: [],
      customTools: [
        {
          name: 'fake_write',
          label: 'fake_write',
          description: 'Write a file',
          parameters: { type: 'object', properties: {} },
          execute: fakeWrite.execute,
        },
      ],
      shellPath: process.env.SHELL ?? 'bash',
      skillPaths: [],
      globalSkillDirs: [],
      disabledSkills: new Set(),
      disabledTools: [],
    }),
  }),
}));

import {
  deleteSession,
  newSession,
  openSession,
  updateSessionVisibility,
} from '../../../../src/core/agent/session/commands';
import { askSession, cancelRun, shutdownSessions } from '../../../../src/core/agent/session/run';
import {
  listSessions,
  preloadPi,
  readSubagentType,
} from '../../../../src/core/agent/session/store';
import { readStoredTask } from '../../../../src/core/agent/tasks/task-history';
import { sessionTurnRecords } from '../../../../src/core/agent/session/turns';
import { taskHistory } from '../../../../src/core/agent/tasks/tasks';
import { hostPorts } from '../../../../src/core/ports';
import { provideTestHostPorts } from '../../host-mock';
import {
  askInput as input,
  recordRequests,
  reply,
  startMockModel,
  stopMockModel,
} from '../../mock-model';

provideTestHostPorts({
  database: () => state.db!,
  desktop: { ...hostPorts().desktop, approve: async () => ({ approved: true }) },
});

const taskCalls = (...calls: object[]) => ({
  kind: 'sse' as const,
  frames: [
    ...calls.map((args, index) =>
      mockFrames.toolCallDelta({
        index,
        id: `call-${index}-${Date.now()}`,
        name: 'task',
        arguments: JSON.stringify(args),
      }),
    ),
    mockFrames.finishFrame('tool_calls'),
  ],
});
const toolNames = (request: RecordedRequest) =>
  ((request.body as { tools?: { function: { name: string } }[] }).tools ?? []).map(
    (tool) => tool.function.name,
  );
const children = (parentId: string) =>
  (
    state
      .db!.prepare('SELECT id FROM sessions WHERE parent_id=? ORDER BY created_at')
      .all(parentId) as { id: string }[]
  ).map(({ id }) => id);
const taskResults = (parentId: string) =>
  openSession(parentId)
    .messages.flatMap((message) => message.parts ?? [])
    .flatMap((part) => (part.type === 'tools' ? part.results : []))
    .filter((result) => result.name === 'task');
let server: MockOpenAiServer;
const recorded = () => recordRequests(server);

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

it('settles a rejected foreground execution as stopped when cancelled from the task panel', async ({
  onTestFinished,
}) => {
  const parent = (await newSession(null)).sessionId!;
  onTestFinished(async () => {
    await deleteSession(parent);
  });
  const recordCompletion = vi.fn();
  const delegate = taskTool(
    { id: parent, publish: () => {}, deliver: async () => {}, recordCompletion },
    root,
    async (taskId, _prompt, signal) => {
      stopForegroundSubagent(parent, taskId);
      signal?.throwIfAborted();
      throw new Error('subagent still running');
    },
    true,
  );
  const result = await delegate.execute(
    'delegate',
    { description: 'inspect', prompt: 'read' },
    undefined,
    undefined,
    undefined as never,
  );
  const details = result.details as SubagentDetails;
  expect(details.status).toBe('stopped');
  expect(recordCompletion).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ id: details.taskId, status: 'stopped', error: expect.any(String) }),
  );
});

it('delivers the complete foreground report when the task history write fails', async ({
  onTestFinished,
}) => {
  const parent = (await newSession(null)).sessionId!;
  onTestFinished(async () => {
    await deleteSession(parent);
  });
  const report = 'a'.repeat(16000) + 'important evidence' + 'z'.repeat(16000);
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  onTestFinished(() => errors.mockRestore());
  const delegate = taskTool(
    {
      id: parent,
      publish: () => {},
      deliver: async () => {},
      recordCompletion() {
        throw new Error('history unavailable');
      },
      readTaskRecord: () => undefined,
    },
    root,
    async () => ({ status: 'completed', reply: report }),
    true,
  );
  const result = await delegate.execute(
    'delegate',
    { description: 'inspect', prompt: 'read' },
    undefined,
    undefined,
    undefined as never,
  );
  expect(result.content).toMatchObject([{ type: 'text', text: expect.stringContaining(report) }]);
});

it('keeps an explicitly read-only delegation restricted across follow-ups from a writable parent', async () => {
  fakeWrite.execute.mockClear();
  const parent = (await newSession(null)).sessionId!;
  const delegate = async (readOnly: boolean, taskId?: string) => {
    const args = { description: 'Inspect', prompt: 'Review the files', readOnly, taskId };
    server.enqueue(taskCalls(args));
    server.enqueue({
      kind: 'sse',
      frames: [
        mockFrames.toolCallDelta({
          index: 0,
          id: taskId ? 'resumed-write' : 'initial-write',
          name: 'fake_write',
          arguments: '{}',
        }),
        mockFrames.finishFrame('tool_calls'),
      ],
    });
    server.enqueue(reply('inspection done'));
    server.enqueue(reply('reported'));
    await askSession(parent, input(taskId ? 'follow up' : 'inspect'));
  };
  await delegate(true);
  const [child] = children(parent);
  expect(child).toBeDefined();
  invalidateSessions();
  await delegate(false, child);
  const attempts = openSession(child!)
    .messages.flatMap((message) => message.toolResults ?? [])
    .filter((result) => result.name === 'fake_write');
  expect(attempts).toHaveLength(2);
  expect(attempts.every((result) => result.output?.isError)).toBe(true);
  expect(fakeWrite.execute).not.toHaveBeenCalled();
}, 30000);

it('locks the subagent type at creation and rejects switching it on resume or steering', async () => {
  const parent = (await newSession(null)).sessionId!;
  const runs: { id: string; readOnly?: boolean; restrictToReads?: boolean }[] = [];
  let steer: (() => Promise<unknown>) | undefined;
  const delegate = taskTool(
    { id: parent, publish: () => {}, deliver: async () => {} },
    root,
    async (id, _prompt, _signal, _onEvent, options) => {
      runs.push({
        id,
        readOnly: options?.readOnly,
        restrictToReads: options?.restrictToReads,
      });
      await steer?.();
      return { status: 'completed', reply: 'done' };
    },
    true,
  );
  let calls = 0;
  const call = (args: object) =>
    delegate.execute(
      `call-${calls++}`,
      { description: 'work', prompt: 'go', ...args },
      undefined,
      undefined,
      undefined as never,
    );
  const start = async (args: object) => ((await call(args)).details as SubagentDetails).taskId;

  const worker = await start({});
  const explore = await start({ readOnly: true });
  const verifier = await start({ agent: 'verifier' });
  const locked = await start({ agent: 'worker', readOnly: true });
  expect([worker, explore, verifier, locked].map(readSubagentType)).toEqual([
    'worker',
    'explore',
    'verifier',
    'worker',
  ]);
  expect(runs.map(({ restrictToReads }) => restrictToReads)).toEqual([false, false, false, true]);

  await expect(call({ agent: 'worker', taskId: explore })).rejects.toThrow('cannot change');
  await expect(call({ agent: 'explore', taskId: worker })).rejects.toThrow('cannot change');
  await expect(call({ agent: 'admin' })).rejects.toThrow();
  expect(runs).toHaveLength(4);
  expect(children(parent)).toHaveLength(4);

  steer = () => expect(call({ agent: 'worker', taskId: explore })).rejects.toThrow('cannot change');
  await call({ taskId: explore });
  expect(runs.at(-1)!.id).toBe(explore);
  expect(readSubagentType(explore)).toBe('explore');

  state
    .db!.prepare('UPDATE workspace_settings SET value=? WHERE key=?')
    .run('unknown', 'session-agent:' + worker);
  expect(readSubagentType(worker)).toBe('explore');
  state.db!.prepare('DELETE FROM workspace_settings WHERE key=?').run('session-agent:' + worker);
  expect(readSubagentType(worker)).toBe('worker');

  await deleteSession(parent);
  expect(
    state
      .db!.prepare('SELECT key FROM workspace_settings WHERE key=?')
      .all('session-agent:' + explore),
  ).toEqual([]);
});

it('子 Agent 历史为空、没有 task 工具，只把最终回复交回父会话；续接时保留它自己的对话', async () => {
  const parent = (await newSession(null)).sessionId!;
  const { requests, stop } = recorded();
  server.enqueue(taskCalls({ description: '整理笔记', prompt: '列出第三章要点' }));
  server.enqueue(reply('要点：极限、连续'));
  server.enqueue(reply('已整理'));
  await askSession(parent, input('帮我派人整理笔记'));
  stop();

  const [parentAsk, childAsk, parentFinal] = requests;
  expect(toolNames(parentAsk!)).toContain('task');
  expect(toolNames(childAsk!)).not.toContain('task');
  expect(JSON.stringify(childAsk!.body)).toContain('列出第三章要点');
  expect(JSON.stringify(childAsk!.body)).not.toContain('帮我派人整理笔记');
  expect(JSON.stringify(parentFinal!.body)).toContain('要点：极限、连续');

  const [child] = children(parent);
  expect(taskResults(parent)[0]!.output?.details).toMatchObject({
    taskId: child,
    status: 'completed',
    reply: '要点：极限、连续',
  } satisfies Partial<SubagentDetails>);
  expect(openSession(child!)).toMatchObject({
    subagent: { parentId: parent, description: '整理笔记' },
    running: false,
  });
  const storedSubagent = () =>
    state
      .db!.prepare(
        'SELECT status, label, reply, notified, collected FROM agent_tasks WHERE session_id=? AND task_id=?',
      )
      .get(parent, child!) as {
      status: string;
      label: string;
      reply: string | null;
      notified: number;
      collected: number;
    };
  expect(storedSubagent()).toEqual({
    status: 'completed',
    label: '整理笔记',
    reply: '要点：极限、连续',
    notified: 1,
    collected: 1,
  });
  expect(listSessions(null, '').map(({ id }) => id)).not.toContain(child);
  await expect(askSession(child!, input('直接问子会话'))).rejects.toThrow('只读');

  const resumed = recorded();
  server.enqueue(taskCalls({ description: '追问', prompt: '再补充例题', taskId: child }));
  server.enqueue(reply('例题：洛必达', 300));
  server.enqueue(reply('补充好了'));
  let resumedRequests = 0;
  let childSeen!: () => void;
  const childStarted = new Promise<void>((resolve) => (childSeen = resolve));
  const stopResumed = server.onRequest(() => {
    if (++resumedRequests === 2) childSeen();
  });
  const resumedTurn = askSession(parent, input('让它再补充例题'));
  await childStarted;
  await vi.waitFor(() =>
    expect(storedSubagent()).toMatchObject({ status: 'running', reply: null, label: '追问' }),
  );
  await resumedTurn;
  stopResumed();
  resumed.stop();
  expect(JSON.stringify(resumed.requests[1]!.body)).toContain('要点：极限、连续');
  expect(children(parent)).toEqual([child]);
  expect(storedSubagent()).toEqual({
    status: 'completed',
    label: '追问',
    reply: '例题：洛必达',
    notified: 1,
    collected: 1,
  });

  const foreign = recorded();
  server.enqueue(taskCalls({ description: '乱续', prompt: '…', taskId: 'not-a-task' }));
  server.enqueue(reply('知道了'));
  await askSession(parent, input('续接一个不存在的'));
  foreign.stop();
  expect(JSON.stringify(foreign.requests[1]!.body)).toContain('No such subagent');
});

it('父会话停止时连带中止子 Agent，子会话保留并记为停止', async () => {
  const parent = (await newSession(null)).sessionId!;
  server.enqueue(taskCalls({ description: '慢任务', prompt: '慢慢做' }));
  server.enqueue(reply('做到一半', 3000));
  let childAsked!: () => void;
  const asked = new Promise<void>((resolve) => (childAsked = resolve));
  let count = 0;
  const stop = server.onRequest(() => {
    if (++count === 2) childAsked();
  });
  const turn = askSession(parent, input('派个慢任务'));
  await asked;
  stop();
  cancelRun(parent);
  await turn;

  const [child] = children(parent);
  const view = openSession(child!);
  expect(view.running).toBe(false);
  expect(view.messages.at(-1)).toMatchObject({ role: 'assistant', stopped: true });
  expect(taskResults(parent)[0]!.output).toMatchObject({
    isError: true,
    details: { taskId: child, status: 'stopped' },
  });
});

it('审查回合派出的子 Agent 继承只读约束', async () => {
  fakeWrite.execute.mockClear();
  const parent = (await newSession(null)).sessionId!;
  server.enqueue(taskCalls({ description: '审查改动', prompt: '检查改动并报告问题' }));
  server.enqueue({
    kind: 'sse',
    frames: [
      mockFrames.toolCallDelta({
        index: 0,
        id: 'write-in-review',
        name: 'fake_write',
        arguments: '{}',
      }),
      mockFrames.finishFrame('tool_calls'),
    ],
  });
  server.enqueue(reply('没有发现问题'));
  server.enqueue(reply('审查完成'));

  await askSession(parent, { ...input('请审查改动'), readOnly: true });

  expect(fakeWrite.execute).not.toHaveBeenCalled();
  const [child] = children(parent);
  expect(
    openSession(child!)
      .messages.flatMap((message) => message.toolResults ?? [])
      .find((result) => result.name === 'fake_write')?.output,
  ).toMatchObject({ isError: true, text: expect.stringContaining('read-only') });
});

it('后台子 Agent 立即返回并占用并发名额，结束时把最终回复作为通知交回父会话', async () => {
  state
    .db!.prepare("INSERT OR REPLACE INTO workspace_settings VALUES ('subagent-limit', '1')")
    .run();
  const parent = (await newSession(null)).sessionId!;
  const parentRequests: RecordedRequest[] = [];
  const stop = server.onRequest((request) => {
    if (!JSON.stringify(request.body).includes('派个后台的')) {
      server.enqueue(reply('整理完了：三点', 800));
      return;
    }
    parentRequests.push(request);
    server.enqueue(
      [
        taskCalls({ description: '后台整理', prompt: '慢慢整理', background: true }),
        taskCalls({ description: '再派', prompt: '超出名额' }),
        reply('已派出'),
        reply('子 Agent 交回了'),
      ][parentRequests.length - 1]!,
    );
  });
  await askSession(parent, input('派个后台的'));
  expect(parentRequests).toHaveLength(3);
  expect(taskResults(parent)[0]!.output?.details).toMatchObject({
    status: 'running',
    background: true,
  } satisfies Partial<SubagentDetails>);
  expect(JSON.stringify(parentRequests[2]!.body)).toContain('concurrency limit (1)');
  await vi.waitFor(() => expect(parentRequests).toHaveLength(4), { timeout: 10_000 });
  await vi.waitFor(() => expect(openSession(parent).running).toBe(false), { timeout: 10_000 });
  stop();
  state.db!.prepare("DELETE FROM workspace_settings WHERE key='subagent-limit'").run();

  expect(JSON.stringify(parentRequests[3]!.body)).toContain('整理完了：三点');
  const [child] = children(parent);
  expect(openSession(parent).messages.filter((message) => message.task)).toMatchObject([
    { task: { taskId: child, kind: 'subagent', status: 'completed', label: '后台整理' } },
  ]);
  expect(openSession(parent).messages.at(-1)).toMatchObject({ content: '子 Agent 交回了' });

  server.enqueue(taskCalls({ description: '前台续接', prompt: '补充后台任务', taskId: child }));
  server.enqueue(reply('前台的新结果'));
  server.enqueue(reply('前台续接完成'));
  await askSession(parent, input('前台续接后台子 Agent'));
  expect(taskHistory(parent)).toEqual([]);
  expect(openSession(child!).messages.at(-1)).toMatchObject({ content: '前台的新结果' });
});

it('归档父会话时子会话一并归档，删除时一并删除', async () => {
  const parent = (await newSession(null)).sessionId!;
  server.enqueue(taskCalls({ description: '随手', prompt: '做一下' }));
  server.enqueue(reply('好了'));
  server.enqueue(reply('完成'));
  await askSession(parent, input('派一个'));
  const [child] = children(parent);
  const archived = () =>
    (
      state.db!.prepare('SELECT archived FROM sessions WHERE id=?').get(child) as {
        archived: number;
      }
    ).archived;

  updateSessionVisibility(parent, { archived: true });
  expect(archived()).toBe(1);
  updateSessionVisibility(parent, { archived: false });
  expect(archived()).toBe(0);
  await deleteSession(parent);
  expect(state.db!.prepare('SELECT id FROM sessions WHERE id=?').get(child)).toBeUndefined();
});

it('forwards the concrete failure reason when a subagent exhausts empty replies', async () => {
  const parent = (await newSession(null)).sessionId!;
  server.enqueue(taskCalls({ description: '空回复测试', prompt: '返回结果' }));
  server.enqueue({ kind: 'sse', frames: [mockFrames.finishFrame('stop')] });
  server.enqueue({ kind: 'sse', frames: [mockFrames.finishFrame('stop')] });
  server.enqueue(reply('子 Agent 失败了'));

  await askSession(parent, input('派一个会空回复的子 Agent'));

  const child = children(parent)[0]!;
  const failure = [...sessionTurnRecords(child).values()].find(({ state }) => state === 'failed');
  expect(failure?.error).toBeTruthy();
  expect(taskResults(parent)[0]!.output).toMatchObject({
    isError: true,
    text: expect.stringContaining(failure!.error!),
  });
  expect(readStoredTask(parent, child)?.error).toBe(failure!.error);
}, 30_000);

it('admits a replayed steering call only once while the child is starting', async ({
  onTestFinished,
}) => {
  const parent = (await newSession(null)).sessionId!;
  onTestFinished(async () => deleteSession(parent));
  const delegate = taskTool(
    { id: parent, publish: () => {}, deliver: async () => {} },
    root,
    async (taskId, _prompt, _signal, _onEvent, options) => {
      const append = () =>
        delegate.execute(
          'followup',
          { taskId, prompt: 'include examples' },
          undefined,
          undefined,
          undefined as never,
        );
      await append();
      const replay = await append();
      expect(replay.content).toMatchObject([
        { type: 'text', text: expect.stringContaining('duplicate') },
      ]);
      expect([...options!.inbox!.pending.values()]).toEqual(['include examples']);
      return { status: 'completed', reply: 'done' };
    },
    true,
  );
  await delegate.execute(
    'initial',
    { description: 'inspect', prompt: 'read' },
    undefined,
    undefined,
    undefined as never,
  );
});

it('delivers distinct calls with identical prompts to one running child at the concurrency limit', async ({
  onTestFinished,
}) => {
  const parent = (await newSession(null)).sessionId!;
  state
    .db!.prepare("INSERT OR REPLACE INTO workspace_settings VALUES ('subagent-limit', '1')")
    .run();
  const childRequests: RecordedRequest[] = [];
  const parentRequests: RecordedRequest[] = [];
  const childStarted = Promise.withResolvers<void>();
  const appended = Promise.withResolvers<void>();
  const stop = server.onRequest((request) => {
    if (!JSON.stringify(request.body).includes('parent-brief')) {
      childRequests.push(request);
      childStarted.resolve();
      if (childRequests.length === 1) {
        server.enqueue({
          kind: 'sse',
          frames: [
            mockFrames.textDelta('initial'),
            { ...mockFrames.finishFrame('stop'), waitFor: appended.promise },
          ],
        });
      } else server.enqueue(reply('updated result'));
      return;
    }
    parentRequests.push(request);
    if (parentRequests.length === 1) {
      server.enqueue(
        taskCalls({ description: 'inspect', prompt: 'initial-check', background: true }),
      );
    } else if (parentRequests.length === 2) {
      const append = { taskId: children(parent)[0], prompt: 'additional-check' };
      const calls = taskCalls(append, append);
      calls.frames[0]!.waitFor = childStarted.promise;
      server.enqueue(calls);
    } else {
      appended.resolve();
      server.enqueue(reply('received'));
    }
  });
  onTestFinished(() => {
    stop();
    state.db!.prepare("DELETE FROM workspace_settings WHERE key='subagent-limit'").run();
  });
  await askSession(parent, input('parent-brief'));
  await vi.waitFor(
    () =>
      expect(parentRequests.some((r) => JSON.stringify(r.body).includes('updated result'))).toBe(
        true,
      ),
    { timeout: 10000 },
  );
  await vi.waitFor(() => expect(openSession(parent).running).toBe(false));
  expect(children(parent)).toHaveLength(1);
  expect(
    childRequests.map(
      (request) => JSON.stringify(request.body).match(/additional-check/g)?.length ?? 0,
    ),
  ).toEqual([0, 1, 2]);
  expect(taskResults(parent).map((r) => r.output?.isError)).not.toContain(true);
  expect(readStoredTask(parent, children(parent)[0]!)).toMatchObject({
    status: 'completed',
    reply: 'updated result',
  });
}, 15_000);

it('routes new and resumed work to configured models and rejects unsupported effort before creating a child', async ({
  onTestFinished,
}) => {
  const provider = state.provider!;
  state.provider = {
    ...provider,
    models: [...provider.models, 'fast/model'],
    modelConfigs: { 'fast/model': { effortLevels: ['low', 'high'], effort: 'low' } },
  };
  onTestFinished(() => {
    state.provider = provider;
  });
  const parent = (await newSession(null)).sessionId!;
  const model = 'p1/fast/model';
  server.enqueue(taskCalls({ description: 'invalid', prompt: 'test', model, effort: 'max' }));
  server.enqueue(reply('rejected'));
  await askSession(parent, input('bad effort'));
  expect(children(parent)).toHaveLength(0);
  for (const effort of [undefined, 'high']) {
    const taskId = children(parent)[0];
    server.enqueue(
      taskCalls({
        description: 'inspect',
        prompt: 'inspect',
        taskId,
        model: taskId ? undefined : model,
        effort,
      }),
    );
    server.enqueue(reply('child result'));
    server.enqueue(reply('received'));
    await askSession(parent, input('delegate'));
    expect(server.requests.at(-2)!.body).toMatchObject({
      model: 'fast/model',
      reasoning_effort: effort ?? 'low',
    });
    expect(server.requests.at(-1)!.body).toMatchObject({ model: 'mock-model' });
  }
  expect(children(parent)).toHaveLength(1);
});
