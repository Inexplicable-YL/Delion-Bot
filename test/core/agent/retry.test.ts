import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { StoredLlmProvider } from '../../../src/core/agent/llm-config';
import type { MockOpenAiServer } from './mock-openai-server';

const root = mkdtempSync(join(tmpdir(), 'delion-retry-'));
const state = vi.hoisted(() => ({
  db: null as Database.Database | null,
  provider: null as StoredLlmProvider | null,
}));
vi.mock('electron', () => ({ app: { getPath: () => root }, shell: {} }));
vi.mock('../../../src/core/agent/providers', () => ({
  llmProviders: () => (state.provider ? [state.provider] : []),
  usableLlmProviders: () => (state.provider ? [state.provider] : []),
}));
vi.mock('../../../src/core/agent/environment', () => ({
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

import { hostPorts } from '../../../src/core/ports';
import { newSession } from '../../../src/core/agent/session/commands';
import { askSession, shutdownSessions } from '../../../src/core/agent/session/run';
import { preloadPi } from '../../../src/core/agent/session/store';
import { provideTestHostPorts } from '../host-mock';
import { askInput, reply, startMockModel, stopMockModel } from '../mock-model';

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
}, 30_000);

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
