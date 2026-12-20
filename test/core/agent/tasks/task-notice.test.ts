import { setBuiltinCapabilities } from '../../../../src/core/capabilities/tools';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { StoredLlmProvider } from '../../../../src/core/agent/model/llm-config';
import { mockFrames, type MockOpenAiServer, type RecordedRequest } from '../mock-openai-server';

const root = mkdtempSync(join(tmpdir(), 'nisyro-task-notice-'));
const state = vi.hoisted(() => ({
  db: null as Database.Database | null,
  provider: null as StoredLlmProvider | null,
}));
vi.mock('electron', () => ({
  app: { getPath: () => root, isPackaged: false, getAppPath: () => root },
}));
vi.mock('../../../../src/core/agent/model/providers', () => ({
  llmProviders: () => (state.provider ? [state.provider] : []),
  usableLlmProviders: () => (state.provider ? [state.provider] : []),
}));
vi.mock('node-pty', () => ({ spawn: vi.fn() }));

import { agentProtocol } from '../../../../src/core/agent/protocol';
import {
  deleteSession,
  newSession,
  openSession,
} from '../../../../src/core/agent/session/commands';
import { sessionBranch, sessionRunning } from '../../../../src/core/agent/session/live';
import {
  askSession,
  cancelRun,
  ensureLive,
  invalidateSessions,
  shutdownSessions,
} from '../../../../src/core/agent/session/run';
import { withdrawQueued } from '../../../../src/core/agent/session/input-queue';
import {
  insertSubagentSession,
  preloadPi,
  writePermissionMode,
} from '../../../../src/core/agent/session/store';
import {
  cleanupRecoveredRemoteTasks,
  markTaskNoticeDelivered,
  listStoredTasks,
  pruneTaskHistory,
  pendingTaskNotices,
  readStoredTask,
  recordTaskCompletion,
  recordTaskProcess,
  recordTaskStart,
  recoverInterruptedTasks,
  sessionTaskHistory,
} from '../../../../src/core/agent/tasks/task-history';
import { sessionTurns } from '../../../../src/core/agent/session/session-read';
import { hostPorts } from '../../../../src/core/ports';
import {
  disposeSessionTasks,
  processStartTime,
  runningTasks,
  stopProcessTree,
  stopSessionTasks,
  stopUserTask,
  taskHistory,
  taskControls,
  taskOutputDirectory,
  trackTask,
  type TaskOutcome,
  type TaskParent,
} from '../../../../src/core/agent/tasks/tasks';
import { locateBash } from '../../../../src/modules/terminal';
import { provideTestHostPorts } from '../../host-mock';
import {
  askInput as input,
  recordRequests,
  reply,
  startMockModel,
  stopMockModel,
} from '../../mock-model';

provideTestHostPorts({ database: () => state.db!, paths: { bash: locateBash } });

const backgroundBash = (command: string) => ({
  kind: 'sse' as const,
  frames: [
    mockFrames.toolCallDelta({
      index: 0,
      id: `call-${Date.now()}`,
      name: 'command',
      arguments: JSON.stringify({ command, background: true }),
    }),
    mockFrames.finishFrame('tool_calls'),
  ],
});
const foregroundBash = (command: string, timeout: number) => ({
  kind: 'sse' as const,
  frames: [
    mockFrames.toolCallDelta({
      index: 0,
      id: `call-${Date.now()}`,
      name: 'command',
      arguments: JSON.stringify({ command, timeout }),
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
  setBuiltinCapabilities(['run_code'], false);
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
  let notifiedAtWake = false;
  const stop = server.onRequest((request) => {
    requests.push(request);
    if (requests.length === 3) {
      runningAtWake = sessionRunning(parent);
      notifiedAtWake = taskHistory(parent)[0]!.notified;
    }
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
  expect(notifiedAtWake).toBe(true);
  expect(taskHistory(parent)[0]).toMatchObject({ notified: true, collected: false });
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

it.each(['正常继续', '撤回插队消息', '停止主对话'])(
  '多个任务在同一轮完成时，每个任务的完成通知只投递一次：%s',
  { timeout: 15_000 },
  async (action) => {
    const parent = (await newSession(null)).sessionId!;
    writePermissionMode(parent, 'full');
    const resume = Promise.withResolvers<void>();
    const requests: RecordedRequest[] = [];
    const stop = server.onRequest((request) => {
      requests.push(request);
      if (requests.length === 2) {
        server.enqueue({
          kind: 'sse',
          frames: [
            mockFrames.textDelta('已启动任务'),
            { ...mockFrames.finishFrame('stop'), waitFor: resume.promise },
          ],
        });
      } else if (requests.length > 2) server.enqueue(reply('已收到任务结果'));
    });
    server.enqueue({
      kind: 'sse',
      frames: [
        ...Array.from({ length: 4 }, (_, index) =>
          mockFrames.toolCallDelta({
            index,
            id: `batch-${index}`,
            name: 'command',
            arguments: JSON.stringify({
              command: `sleep 0.2; echo TASK_${index}`,
              background: true,
            }),
          }),
        ),
        mockFrames.finishFrame('tool_calls'),
      ],
    });
    const turn = askSession(parent, input('同时启动四个后台任务'));
    try {
      try {
        await vi.waitFor(
          () => {
            expect(requests).toHaveLength(2);
            const tasks = taskHistory(parent);
            expect(tasks).toHaveLength(4);
            expect(tasks.every((task) => task.status === 'completed')).toBe(true);
          },
          { timeout: 10_000 },
        );
        if (action === '撤回插队消息') {
          withdrawQueued(parent);
          withdrawQueued(parent);
        } else if (action === '停止主对话') cancelRun(parent);
      } finally {
        resume.resolve();
        await turn;
      }
      await idle(parent);
      await vi.waitFor(() =>
        expect(openSession(parent).messages.filter((message) => message.task)).toHaveLength(4),
      );
      const notices = openSession(parent).messages.flatMap((message) =>
        message.task ? [message.task] : [],
      );
      expect(new Set(notices.map(({ taskId }) => taskId)).size).toBe(4);
      expect(notices).toHaveLength(4);
      if (action !== '停止主对话')
        for (const { taskId } of notices)
          expect(JSON.stringify(requests[2]!.body)).toContain(`taskId: ${taskId}`);
      expect(requests).toHaveLength(action === '停止主对话' ? 2 : 3);
    } finally {
      stop();
    }
  },
);

it('手动停止后台任务后将用户停止原因送入模型并继续父会话', async () => {
  const parent = (await newSession(null)).sessionId!;
  writePermissionMode(parent, 'full');
  const { requests, stop } = recorded();
  server.enqueue(backgroundBash('sleep 30'));
  server.enqueue(reply('任务正在后台运行'));
  try {
    await askSession(parent, input('启动后台任务'));
    const taskId = runningTasks(parent)[0]!.id;
    server.enqueue(reply('任务已由你停止，我不会重新启动'));
    stopUserTask(parent, taskId);
    await vi.waitFor(() => expect(requests).toHaveLength(3), { timeout: 10_000 });
    await idle(parent);
    expect(JSON.stringify(requests[2]!.body)).toContain('The user stopped it manually');
    expect(
      openSession(parent).messages.find((message) => message.task?.taskId === taskId)?.task?.status,
    ).toBe('stopped');
  } finally {
    stop();
  }
});

it('前台子代理运行时推送到任务面板，手动停止后由原工具调用返回结果', async () => {
  const parent = (await newSession(null)).sessionId!;
  writePermissionMode(parent, 'full');
  const send = vi.mocked(hostPorts().broadcaster.send);
  send.mockClear();
  const { requests, stop } = recorded();
  server.enqueue({
    kind: 'sse',
    frames: [
      mockFrames.toolCallDelta({
        index: 0,
        id: 'foreground-child',
        name: 'task',
        arguments: JSON.stringify({ description: '检查项目', prompt: 'Inspect the project' }),
      }),
      mockFrames.finishFrame('tool_calls'),
    ],
  });
  server.enqueue(reply('检查中', 1500));
  server.enqueue(reply('已停止子代理'));
  const turn = askSession(parent, input('检查项目'));
  try {
    const task = await vi.waitFor(() => {
      const task = openSession(parent).tasks?.[0];
      expect(task).toMatchObject({ kind: 'subagent', label: '检查项目' });
      expect(send).toHaveBeenCalledWith(
        'agent:session-update',
        expect.objectContaining({
          sessionId: parent,
          chat: expect.objectContaining({ tasks: [task] }),
        }),
      );
      return task!;
    });
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    agentProtocol.call('stop-task', { sessionId: parent, taskId: task.id });
    await turn;
    const saved = readStoredTask(parent, task.id);
    expect(saved).toMatchObject({
      status: 'stopped',
      collected: true,
      notified: true,
      error: expect.any(String),
    });
    expect(JSON.stringify(requests[2]!.body)).toContain(saved!.error!);
    expect(openSession(parent).tasks).toEqual([]);
    expect(
      openSession(parent).messages.flatMap((message) => message.toolResults ?? []),
    ).toContainEqual(
      expect.objectContaining({
        name: 'task',
        output: expect.objectContaining({
          details: expect.objectContaining({ taskId: task.id, status: 'stopped' }),
        }),
      }),
    );
    expect(openSession(parent).messages.at(-1)).toMatchObject({ content: '已停止子代理' });
  } finally {
    stop();
    await turn;
  }
});

it('关闭联动停止后，正常结束的后台任务仍会唤醒父会话', async ({ onTestFinished }) => {
  state
    .db!.prepare("INSERT OR REPLACE INTO workspace_settings VALUES ('session-preferences', ?)")
    .run(JSON.stringify({ stopCommands: false }));
  onTestFinished(() => {
    state.db!.prepare("DELETE FROM workspace_settings WHERE key='session-preferences'").run();
  });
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

it('前台命令到期转后台，原进程结束后只投递一次结果并唤醒', { timeout: 15_000 }, async () => {
  const parent = (await newSession(null)).sessionId!;
  writePermissionMode(parent, 'full');
  const { requests, stop } = recorded();
  server.enqueue(foregroundBash('echo started; sleep 1; echo promoted-complete', 0.03));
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

it.each([true, false])(
  'steering supersedes a foreground command (already running=%s)',
  async (running) => {
    const id = (await newSession(null)).sessionId!;
    writePermissionMode(id, 'full');
    const entry = await ensureLive(id);
    const marker = join(entry.cwd, 'started.txt');
    const initial = foregroundBash('echo ready > started.txt; sleep 15', 30);
    const finish = Promise.withResolvers<void>();
    if (!running) initial.frames[1]!.waitFor = finish.promise;
    const { requests, stop } = recorded();
    server.enqueue(initial);
    server.enqueue(reply('updated'));
    const turn = askSession(id, input('run'));
    try {
      await vi.waitFor(
        () => {
          expect(requests).toHaveLength(1);
          if (running) expect(existsSync(marker)).toBe(true);
        },
        { timeout: 5000 },
      );
      await askSession(id, input('new-instruction-123'));
      finish.resolve();
      const result = await turn;
      expect(requests).toHaveLength(2);
      expect(JSON.stringify(requests[1]!.body).match(/new-instruction-123/g)).toHaveLength(1);
      expect(result.messages.at(-1)?.content).toBe('updated');
      expect(runningTasks(id)).toEqual([]);
      expect(existsSync(marker)).toBe(running);
      if (running) {
        expect(sessionTaskHistory(id)).toMatchObject([{ status: 'stopped' }]);
        const report = await entry.requestView!.inspect!({ context: 'audit' });
        expect(JSON.parse(report.content[0]!.text)).toMatchObject({
          items: [{ tool: 'command', error_code: 'USER_STEERED' }],
        });
      }
    } finally {
      stop();
      finish.resolve();
      if (sessionRunning(id)) cancelRun(id);
      await turn;
    }
  },
  15000,
);

it('steering stops a foreground subagent but leaves a background command running when its wait is interrupted', async () => {
  const id = (await newSession(null)).sessionId!;
  writePermissionMode(id, 'full');
  const entry = await ensureLive(id);
  server.enqueue(backgroundBash('sleep 30'));
  server.enqueue(reply('started'));
  await askSession(id, input('start'));
  const background = runningTasks(id)[0]!;
  server.enqueue({
    kind: 'sse',
    frames: [
      mockFrames.toolCallDelta({
        index: 0,
        id: 'wait',
        name: 'task_output',
        arguments: JSON.stringify({ taskId: background.id, wait: true, timeout: 20 }),
      }),
      mockFrames.toolCallDelta({
        index: 1,
        id: 'delegate',
        name: 'task',
        arguments: JSON.stringify({ description: 'check', prompt: 'inspect' }),
      }),
      mockFrames.finishFrame('tool_calls'),
    ],
  });
  server.enqueue(reply('working', 10000));
  server.enqueue(reply('updated'));
  const { requests, stop } = recorded();
  const turn = askSession(id, input('inspect'));
  try {
    await vi.waitFor(() => expect(requests).toHaveLength(2), { timeout: 5000 });
    await askSession(id, input('change'));
    await turn;
    expect(runningTasks(id)).toMatchObject([{ id: background.id }]);
    expect(sessionTaskHistory(id)).toContainEqual(
      expect.objectContaining({ kind: 'subagent', status: 'stopped' }),
    );
    const report = await entry.requestView!.inspect!({ context: 'audit' });
    expect(JSON.parse(report.content[0]!.text).items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ tool: 'task', error_code: 'USER_STEERED' }),
        expect.objectContaining({ tool: 'task_output', error_code: 'USER_STEERED' }),
      ]),
    );
  } finally {
    stop();
    if (sessionRunning(id)) cancelRun(id);
    await turn;
    await disposeSessionTasks(id);
  }
}, 15000);

it('前台命令返回后仍在会话任务历史中保留结果', async () => {
  const parent = (await newSession(null)).sessionId!;
  writePermissionMode(parent, 'full');
  const command = 'echo foreground-complete';
  server.enqueue(foregroundBash(command, 10));
  server.enqueue(reply('完成'));
  await askSession(parent, input('运行短命令'));
  expect(runningTasks(parent)).toEqual([]);
  expect(sessionTaskHistory(parent)).toMatchObject([
    { kind: 'bash', label: command, status: 'completed', exitCode: 0 },
  ]);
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
    expect(taskHistory(parent)[0]).toMatchObject({ notified: false, collected: true });
    const { id, startedAt, finishedAt } = taskHistory(parent)[0]!;
    const history = [{ id, startedAt, finishedAt, kind: 'bash', status: 'completed', exitCode: 0 }];
    expect(sessionTaskHistory(parent)).toMatchObject(history);
    await disposeSessionTasks(parent);
    expect(taskHistory(parent)).toEqual([]);
    expect(sessionTaskHistory(parent)).toMatchObject(history);
  } finally {
    stop();
  }
});

it('后台命令开始时就写入任务表，结束更新状态并保留日志路径', async () => {
  const parent = (await newSession(null)).sessionId!;
  writePermissionMode(parent, 'full');
  server.enqueue(backgroundBash('sleep 30'));
  server.enqueue(reply('已启动长任务'));
  await askSession(parent, input('启动长任务'));
  const taskId = runningTasks(parent)[0]!.id;
  expect(
    state
      .db!.prepare(
        'SELECT status, log_path, finished_at FROM agent_tasks WHERE session_id=? AND task_id=?',
      )
      .get(parent, taskId),
  ).toEqual({
    status: 'running',
    log_path: join(taskOutputDirectory(parent), `${taskId}.log`),
    finished_at: null,
  });
  await disposeSessionTasks(parent);
  expect(
    state
      .db!.prepare('SELECT status FROM agent_tasks WHERE session_id=? AND task_id=?')
      .get(parent, taskId),
  ).toEqual({ status: 'stopped' });
});

it('启动时把未结束任务记为失去联系，保留日志并通知一次', async () => {
  const parent = (await newSession(null)).sessionId!;
  const taskId = randomUUID();
  const directory = taskOutputDirectory(parent);
  mkdirSync(directory, { recursive: true });
  const log = join(directory, `${taskId}.log`);
  writeFileSync(log, 'partial build output\n');
  recordTaskStart(parent, {
    id: taskId,
    kind: 'bash',
    label: 'sleep 30',
    startedAt: Date.now() - 5_000,
    full_output_path: log,
  });
  expect(
    state
      .db!.prepare('SELECT status FROM agent_tasks WHERE session_id=? AND task_id=?')
      .get(parent, taskId),
  ).toEqual({ status: 'running' });

  expect(recoverInterruptedTasks()).toBeGreaterThanOrEqual(1);
  expect(
    state
      .db!.prepare(
        'SELECT status, error, notified, finished_at FROM agent_tasks WHERE session_id=? AND task_id=?',
      )
      .get(parent, taskId),
  ).toMatchObject({
    status: 'failed',
    error: expect.stringContaining('TASK_LOST_ON_STARTUP'),
    notified: 0,
    finished_at: expect.any(Number),
  });
  expect(readStoredTask(parent, taskId)?.errorCode).toBe('TASK_LOST_ON_STARTUP');
  expect(readFileSync(log, 'utf8')).toBe('partial build output\n');
  expect(sessionTaskHistory(parent)).toContainEqual(
    expect.objectContaining({
      id: taskId,
      kind: 'bash',
      label: 'sleep 30',
      status: 'failed',
      full_output_path: log,
    }),
  );

  const { requests, stop } = recorded();
  await ensureLive(parent);
  await vi.waitFor(() =>
    expect(
      openSession(parent).messages.find((message) => message.task?.taskId === taskId)?.task,
    ).toMatchObject({ taskId, kind: 'bash', label: 'sleep 30', status: 'failed' }),
  );
  expect(requests).toHaveLength(0);
  stop();
  expect(pendingTaskNotices(parent)).toEqual([]);
  expect(
    state
      .db!.prepare('SELECT notified, notice FROM agent_tasks WHERE session_id=? AND task_id=?')
      .get(parent, taskId),
  ).toEqual({ notified: 1, notice: null });
});

it('停止父会话会递归停止已交卷子 Agent 会话里的后台任务', async () => {
  const parent = (await newSession(null)).sessionId!;
  const child = insertSubagentSession(parent, '已交卷子任务', root);
  const stopped = Promise.withResolvers<TaskOutcome>();
  let stopCalls = 0;
  const childParent: TaskParent = {
    id: child,
    permissionOwner: parent,
    publish: () => {},
    deliver: async () => {},
  };
  trackTask(
    {
      id: randomUUID(),
      parent: childParent,
      kind: 'bash',
      label: 'child background command',
      stop: () => {
        stopCalls += 1;
        stopped.resolve({ status: 'stopped' });
      },
    },
    stopped.promise,
  );
  expect(runningTasks(child)).toHaveLength(1);

  server.enqueue(reply('慢慢想', 3000));
  const turn = askSession(parent, input('想很久'));
  await vi.waitFor(() => expect(sessionRunning(parent)).toBe(true));
  cancelRun(parent);
  await turn;
  expect(stopCalls).toBe(1);
  await vi.waitFor(() => expect(taskHistory(child)[0]?.status).toBe('stopped'));
  expect(runningTasks(child)).toEqual([]);
});

it('只停止子 Agent 时不会递归停止子会话的后台命令', async ({ onTestFinished }) => {
  state
    .db!.prepare("INSERT OR REPLACE INTO workspace_settings VALUES ('session-preferences', ?)")
    .run(JSON.stringify({ stopCommands: false, stopSubagents: true }));
  onTestFinished(() => {
    state.db!.prepare("DELETE FROM workspace_settings WHERE key='session-preferences'").run();
  });
  const parent = (await newSession(null)).sessionId!;
  const child = insertSubagentSession(parent, '已交卷子任务', root);
  const stopped = Promise.withResolvers<TaskOutcome>();
  let stopCalls = 0;
  const childParent: TaskParent = {
    id: child,
    permissionOwner: parent,
    publish: () => {},
    deliver: async () => {},
  };
  trackTask(
    {
      id: randomUUID(),
      parent: childParent,
      kind: 'bash',
      label: 'child background command',
      stop: () => {
        stopCalls += 1;
        stopped.resolve({ status: 'stopped' });
      },
    },
    stopped.promise,
  );
  server.enqueue(reply('慢慢想', 3000));
  const turn = askSession(parent, input('想很久'));
  await vi.waitFor(() => expect(sessionRunning(parent)).toBe(true));
  cancelRun(parent);
  await turn;
  expect(stopCalls).toBe(0);
  expect(runningTasks(child)).toHaveLength(1);

  stopSessionTasks(child);
  expect(stopCalls).toBe(1);
  await vi.waitFor(() => expect(taskHistory(child)[0]?.status).toBe('stopped'));
});

it('重启后模型仍能列出并读取持久化的后台任务与子代理结果', async () => {
  const parent = (await newSession(null)).sessionId!;
  writePermissionMode(parent, 'full');
  const startedAt = Date.now() - 2_000;
  const bashId = randomUUID();
  const directory = taskOutputDirectory(parent);
  mkdirSync(directory, { recursive: true });
  const log = join(directory, `${bashId}.log`);
  writeFileSync(log, 'persisted output after restart\n');
  recordTaskStart(parent, {
    id: bashId,
    kind: 'bash',
    label: 'old build',
    startedAt,
    full_output_path: log,
  });
  recordTaskCompletion(parent, {
    id: bashId,
    kind: 'bash',
    label: 'old build',
    status: 'completed',
    startedAt,
    finishedAt: startedAt + 1_000,
    exitCode: 0,
    full_output_path: log,
    notified: false,
    collected: false,
    outputTruncated: true,
  });
  const subagentId = randomUUID();
  recordTaskCompletion(parent, {
    id: subagentId,
    kind: 'subagent',
    label: 'old review',
    status: 'completed',
    startedAt: startedAt + 100,
    finishedAt: startedAt + 500,
    exitCode: null,
    reply: 'persisted subagent reply',
    notified: false,
    collected: false,
  });
  const taskCall = (id: string, name: string, args: object) => ({
    kind: 'sse' as const,
    frames: [
      mockFrames.toolCallDelta({
        index: 0,
        id,
        name,
        arguments: JSON.stringify(args),
      }),
      mockFrames.finishFrame('tool_calls'),
    ],
  });
  const { requests, stop } = recorded();
  server.enqueue(taskCall('list-stored', 'task_list', {}));
  server.enqueue(taskCall('read-bash', 'task_output', { taskId: bashId }));
  server.enqueue(taskCall('read-bash-again', 'task_output', { taskId: bashId }));
  server.enqueue(taskCall('read-subagent', 'task_output', { taskId: subagentId }));
  server.enqueue(taskCall('stop-finished', 'task_stop', { taskId: bashId }));
  server.enqueue(reply('历史任务已核对'));
  try {
    await askSession(parent, input('查看之前的后台任务'));
  } finally {
    stop();
  }
  expect(requests).toHaveLength(6);
  const body = (index: number) => JSON.stringify(requests[index]!.body);
  expect(body(1)).toContain(bashId);
  expect(body(1)).toContain(subagentId);
  expect(body(1)).toContain('old build');
  expect(body(1)).toContain('output_truncated\\":true');
  expect(body(2)).toContain('persisted output after restart');
  expect(body(2)).toContain('Output log was truncated.');
  const secondRead = JSON.stringify((requests[3]!.body as { messages: unknown[] }).messages.at(-1));
  expect(secondRead).toContain(
    `bytes ${Buffer.byteLength('persisted output after restart\n')}–${Buffer.byteLength('persisted output after restart\n')} of ${Buffer.byteLength('persisted output after restart\n')}`,
  );
  expect(secondRead).not.toContain('persisted output after restart\\n');
  expect(body(4)).toContain('Final reply:\\npersisted subagent reply');
  expect(body(5)).toContain('The task has already finished: completed');
  expect(
    state
      .db!.prepare(
        'SELECT task_id AS id, collected FROM agent_tasks WHERE session_id=? ORDER BY task_id',
      )
      .all(parent),
  ).toEqual(
    expect.arrayContaining([
      { id: bashId, collected: 1 },
      { id: subagentId, collected: 1 },
    ]),
  );
});

it('启动恢复会停止仍存活的已验证进程组', async () => {
  const parent = (await newSession(null)).sessionId!;
  const taskId = randomUUID();
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], {
    detached: true,
    stdio: 'ignore',
  });
  try {
    await once(child, 'spawn');
    const processStart = processStartTime(child.pid!);
    expect(processStart).toBeTruthy();
    recordTaskStart(parent, {
      id: taskId,
      kind: 'bash',
      label: 'surviving process',
      startedAt: Date.now() - 1_000,
    });
    recordTaskProcess(parent, taskId, child.pid!, processStart!);
    const exited = once(child, 'exit');
    recoverInterruptedTasks();
    await Promise.race([
      exited,
      sleep(2_000).then(() => {
        throw new Error('The recovered process group is still running.');
      }),
    ]);
    const row = state
      .db!.prepare('SELECT status, error FROM agent_tasks WHERE session_id=? AND task_id=?')
      .get(parent, taskId) as { status: string; error: string | null };
    expect(row.status).toBe('failed');
    expect(row.error).toContain('still running at startup');
  } finally {
    if (child.pid) stopProcessTree(child.pid);
  }
});

it.skipIf(process.platform === 'win32')('启动恢复会停止组长已退出但仍在运行的进程组', async () => {
  const parent = (await newSession(null)).sessionId!;
  const taskId = randomUUID();
  const leader = spawn(
    process.execPath,
    [
      '-e',
      "require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' }); setTimeout(() => process.exit(0), 200);",
    ],
    { detached: true, stdio: 'ignore' },
  );
  const pid = leader.pid!;
  const exited = once(leader, 'exit');
  try {
    await once(leader, 'spawn');
    const processStart = processStartTime(pid);
    expect(processStart).toBeTruthy();
    recordTaskStart(parent, {
      id: taskId,
      kind: 'bash',
      label: 'leader exited',
      startedAt: Date.now() - 1_000,
    });
    recordTaskProcess(parent, taskId, pid, processStart!);
    await exited;
    expect(() => process.kill(-pid, 0)).not.toThrow();
    recoverInterruptedTasks();
    await vi.waitFor(() => expect(() => process.kill(-pid, 0)).toThrow(), { timeout: 3_000 });
  } finally {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH')
        console.error('Failed to clean up the test process group', error);
    }
  }
});

it('启动恢复会取消仍可能运行的远端任务并清除清理标记', async () => {
  const parent = (await newSession(null)).sessionId!;
  const taskId = randomUUID();
  recordTaskStart(parent, {
    id: taskId,
    kind: 'bash',
    label: 'remote build',
    startedAt: Date.now() - 1_000,
    remoteTarget: { host: 'remote.example', port: 22 },
  });
  recoverInterruptedTasks();
  expect(
    state
      .db!.prepare('SELECT cleanup_pending FROM agent_tasks WHERE session_id=? AND task_id=?')
      .get(parent, taskId),
  ).toEqual({ cleanup_pending: 1 });
  const stop = vi.fn(async () => {});
  await expect(cleanupRecoveredRemoteTasks(parent, stop)).resolves.toBe(1);
  expect(stop).toHaveBeenCalledWith({ host: 'remote.example', port: 22 }, taskId);
  expect(
    state
      .db!.prepare('SELECT cleanup_pending FROM agent_tasks WHERE session_id=? AND task_id=?')
      .get(parent, taskId),
  ).toEqual({ cleanup_pending: 0 });
});

it('过期任务记录与日志会被清理，删除会话会删除任务日志', async () => {
  const parent = (await newSession(null)).sessionId!;
  const dir = taskOutputDirectory(parent);
  mkdirSync(dir, { recursive: true });
  const now = Date.now();
  const oldId = randomUUID();
  const oldLog = join(dir, `${oldId}.log`);
  writeFileSync(oldLog, 'old task output\n');
  recordTaskCompletion(parent, {
    id: oldId,
    kind: 'bash',
    label: 'old task',
    status: 'completed',
    startedAt: now - 31 * 24 * 60 * 60 * 1000,
    finishedAt: now - 30 * 24 * 60 * 60 * 1000 - 1_000,
    exitCode: 0,
    full_output_path: oldLog,
    notified: false,
    collected: false,
  });
  const freshId = randomUUID();
  const freshLog = join(dir, `${freshId}.log`);
  writeFileSync(freshLog, 'fresh task output\n');
  recordTaskCompletion(parent, {
    id: freshId,
    kind: 'bash',
    label: 'fresh task',
    status: 'completed',
    startedAt: now - 2_000,
    finishedAt: now - 1_000,
    exitCode: 0,
    full_output_path: freshLog,
    notified: false,
    collected: false,
  });
  expect(pruneTaskHistory(now)).toBeGreaterThanOrEqual(1);
  expect(readStoredTask(parent, oldId)).toBeUndefined();
  expect(existsSync(oldLog)).toBe(false);
  expect(readStoredTask(parent, freshId)).toBeDefined();
  expect(existsSync(freshLog)).toBe(true);
  await deleteSession(parent);
  expect(existsSync(freshLog)).toBe(false);
});

it('preserves execution timeouts and failure codes in task metadata and output after eviction', async () => {
  const id = (await newSession(null)).sessionId!;
  const taskId = randomUUID();
  const parent: TaskParent = {
    id,
    publish: () => {},
    deliver: async () => {},
    recordCompletion: (task) => recordTaskCompletion(id, task),
    readTaskRecord: (key) => readStoredTask(id, key),
    listTaskRecords: (key) => listStoredTasks(id, key),
  };
  await trackTask(
    { id: taskId, kind: 'bash', label: 'build', parent, stop: () => {} },
    Promise.resolve({
      status: 'failed',
      timedOut: true,
      errorCode: 'BACKGROUND_RUNTIME_LIMIT',
      error: 'deadline reached',
    }),
  ).settled;
  const invoke = async (name: string, args: object) => {
    const tool = taskControls(parent).find((tool) => tool.name === name)!;
    const result = await tool.execute('call', args, undefined, undefined, undefined as never);
    expect(result.details).toMatchObject({
      task: { taskId, status: 'failed', timedOut: true, errorCode: 'BACKGROUND_RUNTIME_LIMIT' },
    });
    const block = result.content[0];
    if (block?.type !== 'text') throw new Error('Expected structured task output');
    return JSON.parse(block.text);
  };
  const outcome = { taskId, errorCode: 'BACKGROUND_RUNTIME_LIMIT', timedOut: true };
  expect(await invoke('task_output', { taskId, format: 'json' })).toMatchObject({
    ...outcome,
    waitTimedOut: false,
  });
  await disposeSessionTasks(id);
  expect(await invoke('task_list', { taskId })).toMatchObject([outcome]);
  expect(await invoke('task_output', { taskId, format: 'json' })).toMatchObject({
    ...outcome,
    waitTimedOut: false,
  });
  recordTaskStart(id, { id: taskId, kind: 'bash', label: 'retry', startedAt: Date.now() });
  const retry = readStoredTask(id, taskId);
  expect(retry?.status).toBe('running');
  expect(retry?.errorCode).toBeUndefined();
  expect(retry?.timedOut).toBeUndefined();
});

it('only acknowledges the persisted notice whose noticeId matches', async () => {
  const parent = (await newSession(null)).sessionId!;
  const taskId = randomUUID();
  const details = (noticeId: string) => ({
    taskId,
    kind: 'bash' as const,
    label: 'task',
    status: 'completed' as const,
    durationMs: 10,
    noticeId,
  });
  recordTaskCompletion(parent, {
    id: taskId,
    kind: 'bash',
    label: 'task',
    status: 'completed',
    startedAt: 1,
    finishedAt: 2,
    exitCode: 0,
    notified: false,
    collected: false,
    notice: { text: 'new completion', details: details('new-notice') },
  });

  markTaskNoticeDelivered(parent, details('old-notice'));
  expect(pendingTaskNotices(parent)).toHaveLength(1);

  markTaskNoticeDelivered(parent, details('new-notice'));
  expect(pendingTaskNotices(parent)).toEqual([]);
  expect(readStoredTask(parent, taskId)?.notified).toBe(true);
});

it('reconciles an unacknowledged completion on reopen and still delivers the next notice for that task', async () => {
  const parent = (await newSession(null)).sessionId!;
  server.enqueue(reply('ready'));
  await askSession(parent, input('start'));
  invalidateSessions();
  const taskId = randomUUID();
  const complete = (noticeId: string) =>
    recordTaskCompletion(parent, {
      id: taskId,
      kind: 'bash',
      label: 'check',
      status: 'completed',
      startedAt: 1,
      finishedAt: 2,
      exitCode: 0,
      notified: false,
      collected: false,
      notice: {
        text: 'finished',
        details: {
          taskId,
          kind: 'bash',
          label: 'check',
          status: 'completed',
          durationMs: 1,
          noticeId,
        },
      },
    });
  const notifications = () =>
    openSession(parent).messages.flatMap((message) =>
      message.task ? [message.task.noticeId] : [],
    );
  const first = randomUUID();
  const second = randomUUID();
  complete(first);
  await ensureLive(parent);
  expect(notifications()).toEqual([first]);
  invalidateSessions();
  complete(first);
  expect(pendingTaskNotices(parent)).toHaveLength(1);
  await ensureLive(parent);
  expect(notifications()).toEqual([first]);
  expect(pendingTaskNotices(parent)).toEqual([]);
  invalidateSessions();
  complete(second);
  await ensureLive(parent);
  expect(notifications()).toEqual([first, second]);
});
