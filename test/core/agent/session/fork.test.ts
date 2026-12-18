import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { MockOpenAiServer } from '../mock-openai-server';

const root = tempRoot('delion-fork-');
const state = vi.hoisted(() => ({
  db: null as Database.Database | null,
  provider: null as import('../../../../src/core/agent/model/llm-config').StoredLlmProvider | null,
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

import { provideTestHostPorts } from '../../host-mock';
import { tempRoot } from '../../host';
import { reply, startMockModel, stopMockModel } from '../../mock-model';

import { forkSession, newSession, openSession } from '../../../../src/core/agent/session/commands';
import { askSession, shutdownSessions } from '../../../../src/core/agent/session/run';
import {
  preloadPi,
  chatShareDirectory,
  chatSessionDirectory,
  row,
} from '../../../../src/core/agent/session/store';

const ask = (id: string, text: string) =>
  askSession(id, { text, attachments: [], context: [], comments: [] });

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

it('从中间一条回复分支：新会话只含到那里为止的历史，原会话照常继续', async () => {
  const source = (await newSession(null)).sessionId!;
  server.enqueue(reply('first answer'));
  await ask(source, '第一问');
  server.enqueue(reply('second answer'));
  const asked = await ask(source, '第二问');

  const [, firstReply, , secondReply] = asked.messages;
  expect(firstReply?.entryId).toBeTruthy();
  expect(secondReply?.entryId).toBeTruthy();
  const sourceRow = state.db!.prepare('SELECT * FROM sessions WHERE id=?').get(source) as {
    file: string;
    cwd: string;
    title: string;
  };
  const before = readFileSync(sourceRow.file, 'utf8');

  const forked = await forkSession(source, firstReply!.entryId!);
  expect(forked.messages.map((message) => message.content)).toEqual(['第一问', 'first answer']);
  expect(forked).toMatchObject({ providerId: 'p1', model: 'mock-model' });
  expect(forked.cwd).toBe(join(sourceRow.cwd, '..', forked.sessionId!));
  expect(
    state.db!.prepare('SELECT title, message_count FROM sessions WHERE id=?').get(forked.sessionId),
  ).toEqual({
    title: `分支：${sourceRow.title}`,
    message_count: 1,
  });
  expect(readFileSync(sourceRow.file, 'utf8')).toBe(before);

  server.enqueue(reply('third answer'));
  await ask(source, '第三问');
  expect(openSession(source).messages).toHaveLength(6);
  expect(openSession(forked.sessionId!).messages).toHaveLength(2);

  server.enqueue(reply('forked answer'));
  const continued = await ask(forked.sessionId!, '分支里接着问');
  expect(continued.messages.map((message) => message.content)).toEqual([
    '第一问',
    'first answer',
    '分支里接着问',
    'forked answer',
  ]);
  expect(readFileSync(sourceRow.file, 'utf8')).not.toContain('forked answer');
});

it('rebases fork history after copying files and keeps missing paths unchanged', async () => {
  const source = (await newSession(null)).sessionId!;
  const report = join(chatShareDirectory(source), 'report file.txt');
  const scratch = join(chatSessionDirectory(source), 'scratch.txt');
  const missing = join(chatShareDirectory(source), 'missing.txt');
  writeFileSync(report, 'report');
  writeFileSync(scratch, 'scratch');
  server.enqueue(reply(`[report](${report}), missing ${missing}`));
  const asked = await ask(source, JSON.stringify({ file: report, scratch, missing }));
  const original = readFileSync(row(source).file, 'utf8');
  const forked = await forkSession(source, asked.messages.at(-1)!.entryId!);
  const target = forked.sessionId!;
  const copiedReport = join(chatShareDirectory(target), 'report file.txt');
  const copiedScratch = join(chatSessionDirectory(target), 'scratch.txt');
  expect(readFileSync(copiedReport, 'utf8')).toBe('report');
  expect(readFileSync(copiedScratch, 'utf8')).toBe('scratch');
  expect(JSON.parse(forked.messages[0]!.content)).toEqual({
    file: copiedReport,
    scratch: copiedScratch,
    missing,
  });
  expect(forked.messages[1]!.content).toBe(`[report](${copiedReport}), missing ${missing}`);
  expect(readFileSync(row(source).file, 'utf8')).toBe(original);
});
