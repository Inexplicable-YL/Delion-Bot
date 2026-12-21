import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { mockFrames, type MockOpenAiServer } from '../mock-openai-server';

const root = mkdtempSync(join(tmpdir(), 'nisyro-ask-user-'));
const state = vi.hoisted(() => ({
  db: null as Database.Database | null,
  provider: null as unknown,
}));
vi.mock('electron', () => ({ app: { getPath: () => root }, shell: {} }));
vi.mock('../../../../src/core/agent/model/providers', () => ({
  llmProviders: () => [state.provider],
  usableLlmProviders: () => [state.provider],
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

import { live } from '../../../../src/core/agent/session/live';
import * as pi from '../../../../src/core/agent/pi';
import { provideTestHostPorts } from '../../host-mock';
import { askInput, reply, startMockModel, stopMockModel } from '../../mock-model';
import { hostPorts } from '../../../../src/core/ports';
import { newSession, runSessionCommand } from '../../../../src/core/agent/session/commands';
import {
  askSession,
  invalidateSessions,
  shutdownSessions,
} from '../../../../src/core/agent/session/run';
import { listSessionTurnChanges } from '../../../../src/core/agent/session/files';
import {
  personalization,
  savePersonalization,
} from '../../../../src/core/agent/prompt/instruction';
import { preloadPi } from '../../../../src/core/agent/session/store';

let server: MockOpenAiServer;

beforeAll(async () => {
  provideTestHostPorts({ paths: { userData: () => root }, database: () => state.db! });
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

function enqueueQuestion() {
  server.enqueue({
    kind: 'sse',
    frames: [
      mockFrames.toolCallDelta({
        index: 0,
        id: 'call-ask',
        name: 'ask_user',
        arguments: JSON.stringify({
          questions: [
            { question: '用哪种？', options: [{ label: 'A' }, { label: 'B', recommended: true }] },
          ],
        }),
      }),
      mockFrames.finishFrame('tool_calls'),
    ],
  });
}

function enqueueCall(id: string, name: string, args: object) {
  server.enqueue({
    kind: 'sse',
    frames: [
      mockFrames.toolCallDelta({ index: 0, id, name, arguments: JSON.stringify(args) }),
      mockFrames.finishFrame('tool_calls'),
    ],
  });
}

it('bounds requests within a tool loop and retains consumed budgets across reopen and resume', async () => {
  const id = (await newSession(null)).sessionId!;
  const start = server.requests.length;
  enqueueCall('inspect', 'get_goal', {});
  const first = await runSessionCommand(id, 'goal', '--requests 1 --seconds 60 inspect scope');
  expect(first.goal).toMatchObject({ objective: 'inspect scope', status: 'blocked', rounds: 1 });
  expect(server.requests).toHaveLength(start + 1);
  expect(live.get(id)?.goal?.budget).toMatchObject({
    requests: 1,
    limits: { requests: 1, seconds: 60 },
  });
  invalidateSessions();
  server.enqueue(reply('more'));
  const second = await runSessionCommand(id, 'goal', 'resume');
  expect(second.goal).toMatchObject({ status: 'blocked', rounds: 2 });
  expect(live.get(id)?.goal?.budget).toMatchObject({
    requests: 2,
    limits: { requests: 2, seconds: 60 },
  });
  expect(server.requests).toHaveLength(start + 2);
});

it('counts provider tokens across a delegated request and stops before another parent request', async () => {
  const id = (await newSession(null)).sessionId!;
  const start = server.requests.length;
  server.enqueue({
    kind: 'sse',
    frames: [
      mockFrames.toolCallDelta({
        index: 0,
        id: 'child',
        name: 'task',
        arguments: JSON.stringify({ description: 'inspect', prompt: 'read this' }),
      }),
      mockFrames.usageFrame(30, 10),
      mockFrames.finishFrame('tool_calls'),
    ],
  });
  server.enqueue({
    kind: 'sse',
    frames: [
      mockFrames.textDelta('e'),
      mockFrames.textDelta('vidence'),
      mockFrames.usageFrame(20, 5),
      mockFrames.finishFrame('stop'),
    ],
  });
  const stopped = await runSessionCommand(id, 'goal', '--tokens 50 delegate');
  expect(stopped.goal?.status).toBe('blocked');
  expect(live.get(id)?.goal?.budget).toMatchObject({ tokens: 65, requests: 2 });
  expect(server.requests).toHaveLength(start + 2);
});

it('interrupts an in-flight goal at the active time limit', async () => {
  const id = (await newSession(null)).sessionId!;
  server.enqueue(reply('late', 4000));
  const stopped = await runSessionCommand(id, 'goal', '--seconds 1 timed work');
  expect(stopped.goal?.status).toBe('blocked');
  const elapsed = live.get(id)!.goal!.budget!.activeMs;
  expect(elapsed).toBeGreaterThanOrEqual(1000);
  expect(elapsed).toBeLessThan(4000);
});

it('requires independent read-only evidence before accepting a revised completion proposal', async () => {
  const id = (await newSession(null)).sessionId!;
  const start = server.requests.length;
  enqueueCall('proposal', 'update_goal', { status: 'complete', reason: 'initial claim' });
  server.enqueue(reply('missing proof-27\nVERDICT: FAIL'));
  enqueueCall('revised', 'update_goal', { status: 'complete', reason: 'corrected claim' });
  enqueueCall('inspect', 'ls', {});
  server.enqueue(reply('confirmed proof-27\nVERDICT: PASS'));
  server.enqueue(reply('done'));
  const result = await runSessionCommand(id, 'goal', '--verify --requests 6 review the directory');
  const requests = server.requests.slice(start);
  expect(requests).toHaveLength(6);
  expect(JSON.stringify(requests[2]!.body)).toContain('missing proof-27');
  expect(JSON.stringify(requests[1]!.body)).toContain('initial claim');
  const tools = (requests[1]!.body as { tools: { function: { name: string } }[] }).tools;
  expect(tools.map((tool) => tool.function.name).sort()).toEqual(['find', 'grep', 'ls', 'read']);
  expect(result.goal).toMatchObject({
    status: 'complete',
    reason: expect.stringContaining('corrected claim'),
  });
  expect(live.get(id)?.goal?.budget?.requests).toBe(6);
});

it('limits verification-only goals to the work and review requests with automatic titles and memory enabled', async ({
  onTestFinished,
}) => {
  const previous = personalization();
  const memory = vi.spyOn(pi, 'summarizePreferences').mockResolvedValue(undefined);
  const title = vi.mocked(pi.summarizeSessionTitle).mockClear();
  onTestFinished(() => {
    memory.mockRestore();
    savePersonalization(previous);
    state.db!.prepare("DELETE FROM workspace_settings WHERE key='session-preferences'").run();
  });
  state
    .db!.prepare("INSERT OR REPLACE INTO workspace_settings VALUES ('session-preferences', ?)")
    .run(JSON.stringify({ generateTitle: true }));
  savePersonalization({ useMemory: true, autoMemory: true });
  const id = (await newSession(null)).sessionId!;
  const start = server.requests.length;
  enqueueCall('proposal', 'update_goal', { status: 'complete', reason: 'work finished' });
  server.enqueue(reply('confirmed result\nVERDICT: PASS'));
  server.enqueue(reply('done'));
  const result = await runSessionCommand(id, 'goal', '--verify inspect work');
  expect(result.goal?.status).toBe('complete');
  expect(server.requests).toHaveLength(start + 3);
  expect(title).not.toHaveBeenCalled();
  expect(memory).not.toHaveBeenCalled();
});

it('keeps new instructions authoritative when a review is already in flight', async () => {
  const id = (await newSession(null)).sessionId!;
  const start = server.requests.length;
  const reviewing = new Promise<void>((resolve) => {
    const stop = server.onRequest(() => {
      if (server.requests.length !== start + 2) return;
      stop();
      resolve();
    });
  });
  enqueueCall('proposal', 'update_goal', { status: 'complete', reason: 'previous claim' });
  server.enqueue(reply('verified earlier work\nVERDICT: PASS', 350));
  server.enqueue(reply('working on revised goal'));
  const running = runSessionCommand(id, 'goal', '--verify --requests 3 initial work');
  await reviewing;
  await runSessionCommand(id, 'goal', 'edit revised work');
  const result = await running;
  expect(result.goal).toMatchObject({ objective: 'revised work', status: 'blocked' });
  expect(server.requests).toHaveLength(start + 3);
});

it('prevents a background child from bypassing the last request or waking an exhausted goal', async () => {
  const id = (await newSession(null)).sessionId!;
  const start = server.requests.length;
  enqueueCall('last', 'task', { description: 'inspect', prompt: 'read this', background: true });
  const stopped = await runSessionCommand(id, 'goal', '--requests 1 delegate');
  expect(stopped.goal?.status).toBe('blocked');
  await vi.waitFor(() =>
    expect(
      state.db!.prepare('SELECT status FROM agent_tasks WHERE session_id=?').get(id),
    ).toMatchObject({ status: expect.stringMatching(/^(stopped|failed)$/) }),
  );
  expect(server.requests).toHaveLength(start + 1);
  expect(live.get(id)?.run).toBeUndefined();
});

it('interrupts a repeated text-only goal loop and starts fresh when the user resumes', async () => {
  const id = (await newSession(null)).sessionId!;
  state
    .db!.prepare("INSERT OR REPLACE INTO workspace_settings VALUES ('session-preferences', ?)")
    .run(JSON.stringify({ goalRounds: 7, generateTitle: false }));
  const start = server.requests.length;
  for (let i = 0; i < 5; i++) server.enqueue(reply('no change'));
  const stopped = await runSessionCommand(id, 'goal', 'check repeated answers');
  expect(stopped.goal).toMatchObject({ status: 'blocked', rounds: 5, maxRounds: 7 });
  expect(server.requests).toHaveLength(start + 5);
  const body = server.requests.at(-1)!.body as { messages: { content: { text: string }[] }[] };
  const records = body.messages
    .at(-1)!
    .content[0]!.text.split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line));
  expect(records).toContainEqual(expect.objectContaining({ repeatedReplies: 4, repeatLimit: 5 }));
  server.enqueue(reply('no change'));
  server.enqueue(reply('no change'));
  const resumed = await runSessionCommand(id, 'goal', 'resume');
  expect(resumed.goal).toMatchObject({ status: 'blocked', rounds: 7, maxRounds: 7 });
});

it('preserves goal request prefixes through automatic continuation and session reopening', async () => {
  const id = (await newSession(null)).sessionId!;
  state
    .db!.prepare("INSERT OR REPLACE INTO workspace_settings VALUES ('session-preferences', ?)")
    .run(JSON.stringify({ goalRounds: 2, generateTitle: false }));
  const start = server.requests.length;
  const objective = 'verify-unique-goal-2718';
  server.enqueue(reply('step-1'));
  server.enqueue(reply('step-2'));
  const stopped = await runSessionCommand(id, 'goal', objective);
  invalidateSessions();
  server.enqueue(reply('step-3'));
  server.enqueue(reply('step-4'));
  const resumed = await runSessionCommand(id, 'goal', 'resume');
  expect(stopped.goal).toMatchObject({ status: 'blocked', rounds: 2, maxRounds: 2 });
  expect(resumed.goal).toMatchObject({ status: 'blocked', rounds: 4, maxRounds: 4 });
  const requests = server.requests
    .slice(start)
    .map(
      ({ body }) =>
        (body as { messages: { role: string; content: string | { text: string }[] }[] }).messages,
    );
  expect(requests).toHaveLength(4);
  for (const [index, messages] of requests.entries()) {
    const previous = requests[index - 1] ?? [];
    expect(messages.slice(0, previous.length)).toEqual(previous);
    const added = messages
      .slice(previous.length)
      .flatMap(({ content }) =>
        typeof content === 'string' ? [content] : content.map(({ text }) => text),
      )
      .join('\n');
    const records = added
      .split('\n')
      .filter((line) => line.startsWith('{'))
      .map((line) => JSON.parse(line));
    expect(records.filter((record) => record.goalRound)).toEqual([
      { goalRound: index + 1, maxRounds: index < 2 ? 2 : 4 },
    ]);
    if (index) {
      expect(added).not.toContain(objective);
      expect(records).toContainEqual(
        expect.objectContaining({
          sourceRound: index,
          resumed: index === 2,
          operations: { ok: 0, error: 0, unfinished: 0 },
        }),
      );
    }
  }
});

it('询问时等待回答，重新打开后继续同一轮，最终回答后才开始新轮次', async () => {
  const id = (await newSession(null)).sessionId!;
  enqueueQuestion();
  const requests = server.requests.length;
  const waiting = await askSession(id, askInput('帮我选'));

  const { notifier, broadcaster } = hostPorts();
  expect(server.requests.length - requests).toBe(1);
  expect(notifier.notifyAwaitingAnswer).toHaveBeenCalledWith(id);
  expect(notifier.notifyRunFinished).not.toHaveBeenCalled();
  expect(broadcaster.send).toHaveBeenCalledWith(
    'agent:run-event',
    expect.objectContaining({ sessionId: id, status: 'waiting_input' }),
  );
  const turnId = waiting.messages[0]!.turnId;
  invalidateSessions();
  server.enqueue(reply('选好了'));
  const completed = await askSession(id, askInput('A'));
  expect(new Set(completed.messages.map((message) => message.turnId))).toEqual(new Set([turnId]));
  expect(await listSessionTurnChanges(id)).toHaveLength(1);
  server.enqueue(reply('收到'));
  const next = await askSession(id, askInput('下一个问题'));
  expect(next.messages.at(-1)!.turnId).not.toBe(turnId);
  expect(await listSessionTurnChanges(id)).toHaveLength(2);
});

it('普通跳过策略立即返回并保留问题', async () => {
  const id = (await newSession(null)).sessionId!;
  state
    .db!.prepare("INSERT OR REPLACE INTO workspace_settings VALUES ('session-preferences', ?)")
    .run(JSON.stringify({ questionPolicy: 'skip', generateTitle: false }));
  enqueueQuestion();
  server.enqueue(reply('继续'));
  const completed = await askSession(id, askInput('比较两种风格'));
  expect(completed.messages.at(-1)?.toolResults?.[0]?.output?.details).toMatchObject({
    async: true,
  });
  expect(completed.messages.at(-1)?.content).toBe('继续');
});

it('目标跳过策略等待一分钟，超时后在原轮次内继续', async () => {
  const id = (await newSession(null)).sessionId!;
  state
    .db!.prepare("INSERT OR REPLACE INTO workspace_settings VALUES ('session-preferences', ?)")
    .run(JSON.stringify({ goalRounds: 1, generateTitle: false }));
  const requests = server.requests.length;
  enqueueQuestion();
  server.enqueue(reply('继续'));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const waiting = await runSessionCommand(id, 'goal', '比较两种风格');
    await vi.advanceTimersByTimeAsync(59999);
    expect(server.requests.length - requests).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    vi.useRealTimers();
    await vi.waitFor(
      () => {
        const turns = state
          .db!.prepare('SELECT turn_id, state FROM agent_turns WHERE session_id=?')
          .all(id);
        expect(turns).toEqual([{ turn_id: waiting.messages[0]!.turnId, state: 'completed' }]);
      },
      { timeout: 3000 },
    );
    expect(server.requests.length - requests).toBe(2);
    expect(JSON.stringify(server.requests.at(-1)?.body)).toContain(
      JSON.stringify('"answer":"B"').slice(1, -1),
    );
  } finally {
    vi.useRealTimers();
  }
});

it('只将用户正文和旧摘要交给记忆模型，并读取结构化提取结果', async () => {
  savePersonalization({ useMemory: true, autoMemory: true, summary: '原有偏好' });
  const id = (await newSession(null)).sessionId!;
  server.enqueue(reply('本轮正文'));
  server.enqueue({
    kind: 'sse',
    frames: [
      mockFrames.toolCallDelta({
        index: 0,
        id: 'capture',
        name: 'submit_memory_extraction',
        arguments: JSON.stringify({
          rollout_summary: '调整偏好',
          rollout_slug: null,
          raw_memory: '以后使用中文',
        }),
      }),
      mockFrames.finishFrame('tool_calls'),
    ],
  });
  await askSession(id, askInput('以后使用中文'));
  await vi.waitFor(() => expect(personalization().summary).toBe('以后使用中文'), { timeout: 4000 });
  const body = server.requests.at(-1)?.body as { messages: { content: string }[] };
  expect(JSON.parse(body.messages.at(-1)!.content)).toEqual({
    previousDocument: '原有偏好',
    events: [{ role: 'user', content: '以后使用中文' }],
  });
});

it('clears the last automatic preference only for a quoted request and keeps the manual profile', async ({
  onTestFinished,
}) => {
  const previous = personalization();
  onTestFinished(() => {
    savePersonalization(previous);
  });
  savePersonalization({
    about: 'manual profile',
    useMemory: true,
    autoMemory: true,
    summary: 'Prefer metric units.',
  });
  const id = (await newSession(null)).sessionId!;
  const message = 'Forget my preference for metric units.';
  server.enqueue(reply('Acknowledged'));
  server.enqueue({
    kind: 'sse',
    frames: [
      mockFrames.toolCallDelta({
        index: 0,
        id: 'forget',
        name: 'submit_memory_extraction',
        arguments: JSON.stringify({
          rollout_summary: 'Removed the only preference',
          rollout_slug: null,
          raw_memory: '',
          clear_request: message,
        }),
      }),
      mockFrames.finishFrame('tool_calls'),
    ],
  });
  await askSession(id, askInput(message));
  await vi.waitFor(
    () => expect(personalization()).toMatchObject({ about: 'manual profile', summary: '' }),
    { timeout: 4000 },
  );
});

it('extracts delivered user corrections in order from one turn', async ({ onTestFinished }) => {
  const previous = personalization();
  onTestFinished(() => {
    savePersonalization(previous);
  });
  savePersonalization({ useMemory: true, autoMemory: true, summary: '' });
  const id = (await newSession(null)).sessionId!;
  const started = new Promise<void>((resolve) => {
    const stop = server.onRequest(() => {
      stop();
      resolve();
    });
  });
  server.enqueue(reply('first response', 300));
  server.enqueue(reply('corrected response'));
  server.enqueue({
    kind: 'sse',
    frames: [
      mockFrames.toolCallDelta({
        index: 0,
        id: 'remember',
        name: 'submit_memory_extraction',
        arguments: JSON.stringify({
          rollout_summary: 'Updated preference',
          rollout_slug: null,
          raw_memory: 'Use metric units',
        }),
      }),
      mockFrames.finishFrame('tool_calls'),
    ],
  });
  const running = askSession(id, askInput('Always use imperial units'));
  await started;
  await askSession(id, askInput('Correction: always use metric units'));
  await running;
  await vi.waitFor(() => expect(personalization().summary).toBe('Use metric units'), {
    timeout: 4000,
  });
  const body = server.requests.at(-1)!.body as { messages: { content: string }[] };
  expect(JSON.parse(body.messages.at(-1)!.content).events).toEqual([
    { role: 'user', content: 'Always use imperial units' },
    { role: 'user', content: 'Correction: always use metric units' },
  ]);
});
