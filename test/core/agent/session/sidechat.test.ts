import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { StoredLlmProvider } from '../../../../src/core/agent/model/llm-config';
import type { MockOpenAiServer, RecordedRequest } from '../mock-openai-server';

const root = mkdtempSync(join(tmpdir(), 'nisyro-sidechat-'));
const state = vi.hoisted(() => ({
  db: null as Database.Database | null,
  provider: null as StoredLlmProvider | null,
}));
vi.mock('electron', () => ({ app: { getPath: () => root }, shell: {} }));
vi.mock('../../../../src/core/agent/model/providers', () => ({
  llmProviders: () => (state.provider ? [state.provider] : []),
  usableLlmProviders: () =>
    state.provider?.enabled && state.provider.apiKey ? [state.provider] : [],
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
import { askInput as input, reply, startMockModel, stopMockModel } from '../../mock-model';
import { newSession, openSession } from '../../../../src/core/agent/session/commands';
import {
  askSession,
  invalidateSessions,
  shutdownSessions,
} from '../../../../src/core/agent/session/run';
import {
  preloadPi,
  readPermissionMode,
  writePermissionMode,
} from '../../../../src/core/agent/session/store';
import {
  askSidechat,
  cancelSidechat,
  hasSidechats,
  shutdownSidechats,
  closeSidechat,
  keepSidechat,
  openSidechat,
} from '../../../../src/core/agent/session/sidechat';

const sent = (request: RecordedRequest) =>
  (request.body as { messages: { content: unknown }[] }).messages.map((message) =>
    JSON.stringify(message.content),
  );
const fileOf = (id: string) =>
  (state.db!.prepare('SELECT file FROM sessions WHERE id=?').get(id) as { file: string }).file;
const rowCount = () =>
  (state.db!.prepare('SELECT COUNT(*) AS n FROM sessions').get() as { n: number }).n;
const sessionFiles = () => readdirSync(join(root, 'pi', 'sessions'), { recursive: true }).length;

async function capture<T>(action: () => Promise<T>) {
  const requests: RecordedRequest[] = [];
  const stop = server.onRequest((request) => requests.push(request));
  try {
    return { result: await action(), requests };
  } finally {
    stop();
  }
}

let server: MockOpenAiServer;

beforeAll(async () => {
  provideTestHostPorts({
    paths: { userData: () => root, home: () => root },
    database: () => state.db!,
  });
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

it('旁问沿用主会话的系统提示与历史，不写文件、不进数据库，关闭即丢弃', async () => {
  const parent = (await newSession(null)).sessionId!;
  server.enqueue(reply('main answer'));
  const main = await capture(() => askSession(parent, input('主问题')));
  const before = readFileSync(fileOf(parent), 'utf8');
  const files = sessionFiles();
  const rows = rowCount();

  expect((await openSidechat(parent)).messages).toEqual([]);
  server.enqueue(reply('side answer'));
  const side = await capture(() => askSidechat(parent, input('顺便问一下')));

  expect(side.result.messages.map((message) => message.content)).toEqual([
    '顺便问一下',
    'side answer',
  ]);
  const mainSent = sent(main.requests[0]!);
  const sideSent = sent(side.requests[0]!);
  const sameInstructions = (message: string) =>
    message
      .replace(/<nisyro-context>[\s\S]*?<\/nisyro-context>/g, '')
      .replace(/,\{"type":"text","text":""\}/g, '')
      .replace(/Approximate context: \d+ of \d+ tokens remain/, 'Approximate context');
  expect(sideSent.slice(0, mainSent.length).map(sameInstructions)).toEqual(
    mainSent.map(sameInstructions),
  );
  expect(sideSent.join('')).toContain('main answer');

  expect(readFileSync(fileOf(parent), 'utf8')).toBe(before);
  expect(sessionFiles()).toBe(files);
  expect(rowCount()).toBe(rows);
  expect(openSession(parent).messages).toHaveLength(2);

  await closeSidechat(parent);
  await expect(askSidechat(parent, input('还在吗'))).rejects.toThrow('旁问已关闭');
  expect((await openSidechat(parent)).messages).toEqual([]);
  await closeSidechat(parent);
});

it('停止和继续旁问只影响旁问本身', async () => {
  const id = (await newSession(null)).sessionId!;
  await openSidechat(id);
  server.enqueue(reply('partial', 5000));
  const started = new Promise<void>((resolve) => {
    const off = server.onRequest(() => {
      off();
      resolve();
    });
  });
  const turn = askSidechat(id, input('顺便问一下'));
  await started;
  cancelSidechat(id);
  const { resumeId } = await turn;
  expect(resumeId).toBeTruthy();
  server.enqueue(reply('done'));
  const result = await askSidechat(id, { resumeId: resumeId! });
  expect(result.resumeId).toBeUndefined();
  expect(result.messages.map((message) => message.role)).toEqual(['user', 'assistant']);
  expect(result.messages.at(-1)?.content).toContain('done');
  expect(openSession(id).messages).toEqual([]);
  await closeSidechat(id);
});

it('保留旁问：成为带「旁问：」前缀的新会话，含借来的历史与旁问内容，之后各自继续', async () => {
  const parent = (await newSession(null)).sessionId!;
  writePermissionMode(parent, 'plan');
  server.enqueue(reply('main answer'));
  await askSession(parent, input('主问题'));
  await openSidechat(parent);
  server.enqueue(reply('side answer'));
  await askSidechat(parent, input('旁问'));

  const kept = await keepSidechat(parent);
  expect(readPermissionMode(kept.sessionId!)).toBe('plan');
  expect(kept.permissionMode).toBe('plan');
  expect(kept.messages.map((message) => message.content)).toEqual([
    '主问题',
    'main answer',
    '旁问',
    'side answer',
  ]);
  expect(
    state.db!.prepare('SELECT title, message_count FROM sessions WHERE id=?').get(kept.sessionId),
  ).toEqual({ title: '旁问：主问题', message_count: 2 });
  await expect(askSidechat(parent, input('还在吗'))).rejects.toThrow('旁问已关闭');

  server.enqueue(reply('kept answer'));
  expect((await askSession(kept.sessionId!, input('接着问'))).messages).toHaveLength(6);
  expect(openSession(parent).messages).toHaveLength(2);
});

it.each(['停用', '删除'] as const)('%s提供商后，已有旁问拒绝新请求并保留内容', async (action) => {
  const parent = (await newSession(null)).sessionId!;
  server.enqueue(reply('main answer'));
  await askSession(parent, input('主问题'));
  await openSidechat(parent);
  server.enqueue(reply('side answer'));
  const before = await askSidechat(parent, input('旁问'));
  const provider = state.provider!;
  state.provider = action === '停用' ? { ...provider, enabled: false } : null;
  invalidateSessions(provider.id);
  try {
    const blocked = await capture(() =>
      expect(askSidechat(parent, input('不应发给旧服务的新内容'))).rejects.toThrow(),
    );
    expect(blocked.requests).toHaveLength(0);
    expect((await openSidechat(parent)).messages).toEqual(before.messages);
    const kept = await keepSidechat(parent);
    expect(kept.modelUnavailable).toBe(true);
    expect(kept.messages.map((message) => message.content)).toContain('side answer');
  } finally {
    state.provider = provider;
    await closeSidechat(parent);
  }
});

it('closes an opening sidechat without reviving it or preventing a later reopen', async () => {
  const parentId = (await newSession(null)).sessionId!;
  const pending = openSidechat(parentId);
  expect(hasSidechats()).toBe(true);
  const stopping = shutdownSidechats();
  await Promise.all([
    expect(pending).rejects.toThrow(),
    expect(openSidechat(parentId)).rejects.toThrow(),
    stopping,
    shutdownSidechats(),
  ]);
  expect(hasSidechats()).toBe(false);
  await openSidechat(parentId);
  await closeSidechat(parentId);
});

it('closes an active sidechat once while its answer is being cancelled', async () => {
  const parentId = (await newSession(null)).sessionId!;
  await openSidechat(parentId);
  const requested = Promise.withResolvers<void>();
  const stop = server.onRequest(() => requested.resolve());
  try {
    server.enqueue(reply('pending', 500));
    const answer = askSidechat(parentId, input('wait'));
    await requested.promise;
    await Promise.all([closeSidechat(parentId), closeSidechat(parentId), answer]);
    expect(hasSidechats()).toBe(false);
  } finally {
    stop();
  }
});
