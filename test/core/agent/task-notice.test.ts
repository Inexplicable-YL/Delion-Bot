import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { StoredLlmProvider } from '../../../src/core/agent/llm-config';
import { mockFrames, type MockOpenAiServer, type RecordedRequest } from './mock-openai-server';

const root = mkdtempSync(join(tmpdir(), 'delion-task-notice-'));
const state = vi.hoisted(() => ({
  db: null as Database.Database | null,
  provider: null as StoredLlmProvider | null,
}));
vi.mock('electron', () => ({
  app: { getPath: () => root, isPackaged: false, getAppPath: () => root },
}));
vi.mock('../../../src/core/agent/providers', () => ({
  llmProviders: () => (state.provider ? [state.provider] : []),
  usableLlmProviders: () => (state.provider ? [state.provider] : []),
}));
vi.mock('node-pty', () => ({ spawn: vi.fn() }));

import { newSession, openSession } from '../../../src/core/agent/session/commands';
import { sessionBranch, sessionRunning } from '../../../src/core/agent/session/live';
import { askSession, cancelRun, shutdownSessions } from '../../../src/core/agent/session/run';
import { preloadPi, writePermissionMode } from '../../../src/core/agent/session/store';
import { sessionTurns } from '../../../src/core/agent/session-read';
import { locateBash } from '../../../src/modules/terminal';
import { runningTasks } from '../../../src/core/agent/tasks';
import { provideTestHostPorts } from '../host-mock';
import {
  askInput as input,
  recordRequests,
  reply,
  startMockModel,
  stopMockModel,
} from '../mock-model';

provideTestHostPorts({ database: () => state.db!, paths: { bash: locateBash } });

const backgroundBash = (command: string) => ({
  kind: 'sse' as const,
  frames: [
    mockFrames.toolCallDelta({
      index: 0,
      id: `call-${Date.now()}`,
      name: 'sandbox_command',
      arguments: JSON.stringify({ command, background: true }),
    }),
    mockFrames.finishFrame('tool_calls'),
  ],
});
const foregroundBash = (command: string) => ({
  kind: 'sse' as const,
  frames: [
    mockFrames.toolCallDelta({
      index: 0,
      id: `call-${Date.now()}`,
      name: 'sandbox_command',
      arguments: JSON.stringify({ command, timeout: 0.03 }),
    }),
    mockFrames.finishFrame('tool_calls'),
  ],
});
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const idle = (id: string) =>
  vi.waitFor(() => expect(sessionRunning(id)).toBe(false), { timeout: 10_000 });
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

it('父会话空闲时自动开一轮处理通知，界面显示运行中；只投递一次，会话读取里自成一轮', async () => {
  const parent = (await newSession(null)).sessionId!;
  writePermissionMode(parent, 'full');
  const requests: RecordedRequest[] = [];
  let runningAtWake = false;
  const stop = server.onRequest((request) => {
    requests.push(request);
    if (requests.length === 3) runningAtWake = sessionRunning(parent);
  });
  server.enqueue(backgroundBash('sleep 0.3; echo 构建完成'));
  server.enqueue(reply('已在后台构建'));
  server.enqueue(reply('构建好了'));
  await askSession(parent, input('后台跑构建'));
  expect(requests).toHaveLength(2);
  await vi.waitFor(() => expect(requests).toHaveLength(3), { timeout: 10_000 });
  await idle(parent);
  await sleep(300);
  stop();

  expect(runningAtWake).toBe(true);
  expect(requests).toHaveLength(3);
  expect(JSON.stringify(requests[2]!.body)).toContain('构建完成');
  const messages = openSession(parent).messages;
  const notice = messages.find((message) => message.task);
  expect(messages.filter((message) => message.task)).toHaveLength(1);
  expect(notice!.task).toMatchObject({ kind: 'bash', status: 'completed' });
  expect(messages[messages.indexOf(notice!) + 1]).toMatchObject({
    role: 'assistant',
    content: '构建好了',
    turnId: notice!.task!.turnId,
  });
  const last = sessionTurns(sessionBranch(parent).branch).at(-1)!;
  expect(last).toMatchObject({
    turnId: notice!.task!.turnId,
    reply: '构建好了',
    status: 'completed',
  });
  expect(last.user).toContain('Background task finished');
});

it('主对话停止不影响后台任务，之后正常结束的任务仍会唤醒父会话', async () => {
  const parent = (await newSession(null)).sessionId!;
  writePermissionMode(parent, 'full');
  const { requests, stop } = recorded();
  server.enqueue(backgroundBash('sleep 1; echo 迟到的结果'));
  server.enqueue(reply('慢慢说', 3000));
  const turn = askSession(parent, input('跑完再说'));
  await vi.waitFor(() => expect(requests).toHaveLength(2), { timeout: 10_000 });
  cancelRun(parent);
  await turn;
  server.enqueue(reply('看到迟到的结果'));
  await vi.waitFor(() => expect(requests).toHaveLength(3), { timeout: 10_000 });
  await idle(parent);
  stop();

  expect(JSON.stringify(requests[2]!.body)).toContain('迟到的结果');
  expect(openSession(parent).messages.at(-1)).toMatchObject({ content: '看到迟到的结果' });
});

it('前台命令到期转后台，原进程结束后只投递一次结果并唤醒', async () => {
  const parent = (await newSession(null)).sessionId!;
  writePermissionMode(parent, 'full');
  const { requests, stop } = recorded();
  server.enqueue(foregroundBash('echo started; sleep 1; echo promoted-complete'));
  server.enqueue(reply('等待任务完成'));
  server.enqueue(reply('任务已完成'));
  try {
    await askSession(parent, input('运行并保留长命令'));
    expect(JSON.stringify(requests[1]!.body)).toContain('promoted');
    await vi.waitFor(() => expect(requests).toHaveLength(3), { timeout: 10_000 });
    await idle(parent);
    expect(openSession(parent).messages.filter((message) => message.task)).toHaveLength(1);
    expect(JSON.stringify(requests[2]!.body)).toContain('promoted-complete');
  } finally {
    stop();
  }
});

it('同一步读取已完成任务后撤销待送达通知，不重复开启一轮', async () => {
  const parent = (await newSession(null)).sessionId!;
  writePermissionMode(parent, 'full');
  const requests: RecordedRequest[] = [];
  const stop = server.onRequest((request) => {
    requests.push(request);
    if (requests.length === 2) {
      const taskId = runningTasks(parent)[0]!.id;
      server.enqueue({
        kind: 'sse',
        frames: [
          {
            ...mockFrames.toolCallDelta({
              index: 0,
              id: 'collect',
              name: 'task_output',
              arguments: JSON.stringify({ taskId, wait: true }),
            }),
            delayMs: 800,
          },
          mockFrames.finishFrame('tool_calls'),
        ],
      });
    } else if (requests.length === 3) server.enqueue(reply('已收集结果'));
  });
  server.enqueue(backgroundBash('sleep 0.2; echo collected-once'));
  try {
    await askSession(parent, input('启动并读取任务'));
    await sleep(100);
    expect(requests).toHaveLength(3);
    expect(JSON.stringify(requests[2]!.body)).toContain('collected-once');
    expect(openSession(parent).messages.filter((message) => message.task)).toHaveLength(0);
  } finally {
    stop();
  }
});
