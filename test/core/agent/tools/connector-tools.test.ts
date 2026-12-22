import { hostPorts, type ApprovalRequest } from '../../../../src/core/ports';
import { sessionBranch } from '../../../../src/core/agent/session/live';
import { recallOutput } from '../../../../src/core/agent/context/result-history';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type Database from 'better-sqlite3';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { StoredLlmProvider } from '../../../../src/core/agent/model/llm-config';
import { mockFrames, type MockOpenAiServer } from '../mock-openai-server';

const root = mkdtempSync(join(tmpdir(), 'nisyro-connector-'));
const state = vi.hoisted(() => ({
  db: null as Database.Database | null,
  provider: null as StoredLlmProvider | null,
}));
vi.mock('electron', () => ({ app: { getPath: () => root }, shell: {} }));
vi.mock('../../../../src/core/agent/model/providers', () => ({
  llmProviders: () => (state.provider ? [state.provider] : []),
  usableLlmProviders: () => (state.provider ? [state.provider] : []),
}));

import {
  addMcpServer,
  listMcpServers,
  removeMcpServer,
} from '../../../../src/core/capabilities/mcp';
import { commandOutputDirectory } from '../../../../src/core/agent/sandbox/command-output';
import { newSession } from '../../../../src/core/agent/session/commands';
import { askSession, shutdownSessions } from '../../../../src/core/agent/session/run';
import { preloadPi, setSessionPtc } from '../../../../src/core/agent/session/store';
import { provideTestHostPorts } from '../../host-mock';
import { askInput, reply, startMockModel, stopMockModel } from '../../mock-model';

const echoServer = fileURLToPath(new URL('../../capabilities/echo-server.ts', import.meta.url));
const echoConfig = {
  name: 'echo-srv',
  transport: 'stdio' as const,
  command: process.execPath,
  args: [echoServer],
  env: {},
};

const approve = vi.fn(async (request: ApprovalRequest) =>
  request.kind === 'tool'
    ? ({ approved: true } as const)
    : ({ approved: false, reason: 'rejected' } as const),
);
provideTestHostPorts({
  desktop: { ...hostPorts().desktop, approve },
  database: () => state.db!,
  paths: { userData: () => root },
});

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
  for (const view of await listMcpServers()) await removeMcpServer(view.id);
  await stopMockModel({ server, db: state.db }, root);
});

it('连接器返回超长文本时只给出预览并保存完整输出', async () => {
  await addMcpServer(echoConfig);
  const id = (await newSession(null)).sessionId!;
  setSessionPtc(id, false);
  const start = server.requests.length;
  server.enqueue({
    kind: 'sse',
    frames: [
      mockFrames.toolCallDelta({
        index: 0,
        id: 'echo-long',
        name: 'mcp_echo_srv_echo',
        arguments: JSON.stringify({ message: 'x'.repeat(70_000) }),
      }),
      mockFrames.finishFrame('tool_calls'),
    ],
  });
  server.enqueue(reply('完成'));

  const chat = await askSession(id, askInput('回显一段长文本'));

  expect(approve).toHaveBeenCalledOnce();
  expect(chat.messages.at(-1)?.content).toBe('完成');
  const body = JSON.stringify(server.requests[start + 1]?.body);
  expect(body).toContain('[Preview only. Use read or grep with full_output_path:');
  const files = readdirSync(commandOutputDirectory(id));
  expect(files).toHaveLength(1);
  const saved = readFileSync(join(commandOutputDirectory(id), files[0]!));
  expect(saved.length).toBeGreaterThan(70_000);
  expect(saved.toString('utf8').startsWith('echo:')).toBe(true);
}, 30_000);

it('keeps defined falsy connector data and failure details in model tool results', async () => {
  if (!(await listMcpServers()).length) await addMcpServer(echoConfig);
  const id = (await newSession(null)).sessionId!;
  setSessionPtc(id, false);
  const start = server.requests.length;
  server.enqueue({
    kind: 'sse',
    frames: [
      mockFrames.toolCallDelta({
        index: 0,
        id: 'echo-off',
        name: 'mcp_echo_srv_echo',
        arguments: JSON.stringify({ message: 'false-structured' }),
      }),
      mockFrames.finishFrame('tool_calls'),
    ],
  });
  server.enqueue(reply('ALLOW'));
  server.enqueue(reply('完成'));

  const chat = await askSession(id, askInput('回显关闭状态'));

  expect(chat.messages.at(-1)?.content).toBe('完成');
  expect(JSON.stringify(server.requests[start + 2]?.body)).toContain('off\\nfalse');

  const failureStart = server.requests.length;
  server.enqueue({
    kind: 'sse',
    frames: [
      mockFrames.toolCallDelta({
        index: 0,
        id: 'connector-fail',
        name: 'mcp_echo_srv_fail',
        arguments: '{}',
      }),
      mockFrames.finishFrame('tool_calls'),
    ],
  });
  server.enqueue(reply('ALLOW'));
  server.enqueue(reply('处理失败'));
  await askSession(id, askInput('调用失败工具'));
  const failureBody = JSON.stringify(server.requests[failureStart + 2]?.body);
  expect(failureBody).toContain('RATE_LIMITED');
  expect(failureBody).toContain('1x1');
  expect(failureBody).not.toContain('data:image/');
}, 30_000);

it('keeps a large plain connector result intact for a run_code child', async () => {
  if (!(await listMcpServers()).length) await addMcpServer(echoConfig);
  const id = (await newSession(null)).sessionId!;
  setSessionPtc(id, true);
  const start = server.requests.length;
  server.enqueue({
    kind: 'sse',
    frames: [
      mockFrames.toolCallDelta({
        index: 0,
        id: 'long-plain',
        name: 'run_code',
        arguments: JSON.stringify({
          code: "const r=await tools.mcp_echo_srv_echo({message:'long-plain'}); return [r.isError,r.data.length,r.truncation.truncated]",
        }),
      }),
      mockFrames.finishFrame('tool_calls'),
    ],
  });
  server.enqueue(reply('ALLOW'));
  server.enqueue(reply('完成'));

  const chat = await askSession(id, askInput('读取完整长文本'));

  expect(chat.messages.at(-1)?.content).toBe('完成');
  const body = JSON.stringify(server.requests[start + 2]?.body);
  expect(body).toContain('[false,70000,false]');
  const { branch } = sessionBranch(id);
  const index = recallOutput(branch, { tool: 'run_code' });
  const program = index.items?.[0];
  if (!program) throw Error('Missing program result');
  expect(program.artifactCount).toBe(1);
  const actions = recallOutput(branch, { ref: program.ref, callOffset: 0 });
  if (!('calls' in actions)) throw Error('Missing program calls');
  expect(actions.calls).toMatchObject([
    { tool: 'mcp_echo_srv_echo', status: 'ok', artifactOffset: 0 },
  ]);
  const page = recallOutput(branch, {
    ref: program.ref,
    artifactOffset: actions.calls[0]!.artifactOffset,
  });
  const file = 'artifacts' in page ? page.artifacts?.[0] : undefined;
  if (!file) throw Error('Missing saved file');
  expect(file).toMatchObject({ kind: 'display', tool: 'mcp_echo_srv_echo' });
  expect(readFileSync(file.path, 'utf8').length).toBe(70000);
}, 30_000);
