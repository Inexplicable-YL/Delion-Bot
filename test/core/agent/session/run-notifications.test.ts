import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { StoredLlmProvider } from '../../../../src/core/agent/llm-config';
import { mockFrames, type MockOpenAiServer } from '../mock-openai-server';

const root = mkdtempSync(join(tmpdir(), 'delion-run-notify-'));
const state = vi.hoisted(() => ({
  db: null as Database.Database | null,
  provider: null as StoredLlmProvider | null,
}));
vi.mock('electron', () => ({ app: { getPath: () => root }, shell: {} }));
vi.mock('../../../../src/core/agent/providers', () => ({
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

import { provideTestHostPorts } from '../../host-mock';
import { askInput, reply, startMockModel, stopMockModel } from '../../mock-model';
import { hostPorts } from '../../../../src/core/ports';
import { newSession, runSessionCommand } from '../../../../src/core/agent/session/commands';
import { askSession, shutdownSessions } from '../../../../src/core/agent/session/run';
import { preloadPi } from '../../../../src/core/agent/session/store';

let server: MockOpenAiServer;

beforeAll(async () => {
  provideTestHostPorts({ paths: { userData: () => root }, database: () => state.db! });
  const mock = await startMockModel();
  server = mock.server;
  state.provider = mock.provider;
  state.db = mock.db;
  state
    .db!.prepare("INSERT OR REPLACE INTO workspace_settings VALUES ('session-preferences', ?)")
    .run(JSON.stringify({ generateTitle: false }));
  await preloadPi();
});

beforeEach(() => {
  vi.mocked(hostPorts().notifier.notifyRunFinished).mockClear();
});

afterAll(async () => {
  await shutdownSessions(1000);
  await stopMockModel({ server, db: state.db }, root);
});

it('普通对话结束时按普通任务提醒', async () => {
  const id = (await newSession(null)).sessionId!;
  server.enqueue(reply('好了'));
  await askSession(id, askInput('整理一下'));
  expect(hostPorts().notifier.notifyRunFinished).toHaveBeenCalledExactlyOnceWith(id, 'completed');
});

it('自动化任务送达后按自动化任务提醒，并带上任务标题', async () => {
  const id = (await newSession(null)).sessionId!;
  server.enqueue(reply('日报已生成'));
  const onDelivered = vi.fn();
  await askSession(
    id,
    { ...askInput('生成日报'), scheduled: { title: '每日日报', manual: false } },
    undefined,
    { signal: new AbortController().signal, onDelivered },
  );
  expect(onDelivered).toHaveBeenCalledOnce();
  expect(hostPorts().notifier.notifyRunFinished).toHaveBeenCalledExactlyOnceWith(
    id,
    'completed',
    'schedule',
    '每日日报',
  );
});

it('目标在本轮完成时按目标达成提醒，并带上目标内容', async () => {
  const id = (await newSession(null)).sessionId!;
  server.enqueue({
    kind: 'sse',
    frames: [
      mockFrames.toolCallDelta({
        index: 0,
        id: 'call-goal',
        name: 'update_goal',
        arguments: JSON.stringify({ status: 'complete' }),
      }),
      mockFrames.finishFrame('tool_calls'),
    ],
  });
  server.enqueue(reply('目标完成'));
  await runSessionCommand(id, 'goal', '写完发布说明');
  expect(hostPorts().notifier.notifyRunFinished).toHaveBeenCalledExactlyOnceWith(
    id,
    'completed',
    'goal',
    '写完发布说明',
  );
});
