import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { StoredLlmProvider } from '../../../../src/core/agent/llm-config';
import { mockFrames, type MockOpenAiServer, type RecordedRequest } from '../mock-openai-server';

const root = mkdtempSync(join(tmpdir(), 'delion-permission-lifecycle-'));
const state = vi.hoisted(() => ({
  db: null as Database.Database | null,
  provider: null as StoredLlmProvider | null,
}));
vi.mock('electron', () => ({
  app: { getPath: () => root, isPackaged: false, getAppPath: () => root },
}));
vi.mock('../../../../src/core/agent/providers', () => ({
  llmProviders: () => (state.provider ? [state.provider] : []),
  usableLlmProviders: () => (state.provider ? [state.provider] : []),
}));
vi.mock('../../../../src/core/capabilities/skills', () => ({
  builtinSkillsDirectory: () => join(root, 'skills'),
  ensureBuiltinSkills: () => {},
  effectiveDisabledSkills: () => new Set<string>(),
  globalSkillDirectories: () => [join(root, 'skills')],
  listGlobalSkills: () => [],
  readDisabledSkillPaths: () => new Set<string>(),
}));
vi.mock('../../../../src/core/capabilities/mcp', () => ({
  mcpToolDefinitions: async () => [],
  executeMcpTool: vi.fn(),
}));
vi.mock('../../../../src/core/capabilities/command-server', () => ({}));
vi.mock('../../../../src/core/capabilities/tools', () => ({
  readDisabledTools: () => new Set<string>(),
}));
vi.mock('node-pty', () => ({ spawn: vi.fn() }));

import { live, sessionRunning } from '../../../../src/core/agent/session/live';
import {
  archiveProjectSessions,
  moveSession,
  setSessionPermissionMode,
  newSession,
  updateSessionVisibility,
} from '../../../../src/core/agent/session/commands';
import { askSession, shutdownSessions } from '../../../../src/core/agent/session/run';
import {
  chatSessionDirectory,
  chatShareDirectory,
  preloadPi,
  readPermissionMode,
  writePermissionMode,
} from '../../../../src/core/agent/session/store';
import { runningTasks } from '../../../../src/core/agent/tasks';
import { locateBash } from '../../../../src/modules/terminal';
import { hostPorts, type Approval, type ApprovalRequest } from '../../../../src/core/ports';
import { provideTestHostPorts } from '../../host-mock';
import { askInput as input, reply, startMockModel, stopMockModel } from '../../mock-model';

const confirmFullAccess =
  vi.fn<(request: Extract<ApprovalRequest, { kind: 'full' }>) => Promise<boolean>>();
const approveFileChange =
  vi.fn<(request: Extract<ApprovalRequest, { kind: 'file' }>) => Promise<Approval>>();
provideTestHostPorts({
  database: () => state.db!,
  desktop: {
    ...hostPorts().desktop,
    approve: async (request) => {
      if (request.kind === 'full') return { approved: await confirmFullAccess(request) };
      if (request.kind === 'file') return approveFileChange(request);
      return { approved: false };
    },
  },
  paths: {
    userData: () => join(root, 'user'),
    storage: () => join(root, 'storage'),
    home: () => root,
    temp: () => join(root, 'tmp'),
    documents: () => root,
    bash: locateBash,
  },
  projects: {
    ...hostPorts().projects,
    find: (id) =>
      id === 'workspace-project' ? { name: '课题', path: join(root, 'project') } : null,
  },
});

const backgroundBash = (command: string) => ({
  kind: 'sse' as const,
  frames: [
    mockFrames.toolCallDelta({
      index: 0,
      id: `call-${command.length}`,
      name: 'sandbox_command',
      arguments: JSON.stringify({ command, background: true }),
    }),
    mockFrames.finishFrame('tool_calls'),
  ],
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
  await stopMockModel({ server, db: state.db }, root);
});

it('完全访问在宿主明确确认后才生效', async () => {
  const parent = (await newSession(null)).sessionId!;
  state
    .db!.prepare('INSERT INTO workspace_settings VALUES (?, ?)')
    .run(`session-permission:${parent}`, 'full');
  expect(readPermissionMode(parent)).toBe('read-only');
  confirmFullAccess.mockResolvedValueOnce(false);
  expect((await setSessionPermissionMode(parent, 'full')).permissionMode).toBe('read-only');
  expect(readPermissionMode(parent)).toBe('read-only');

  let confirm!: (allow: boolean) => void;
  confirmFullAccess.mockReturnValueOnce(new Promise((resolve) => (confirm = resolve)));
  const pending = setSessionPermissionMode(parent, 'full');
  expect(readPermissionMode(parent)).toBe('read-only');
  confirm(true);
  expect((await pending).permissionMode).toBe('full');
  expect(confirmFullAccess).toHaveBeenLastCalledWith({
    kind: 'full',
    session: parent,
    signal: expect.any(AbortSignal),
  });
  await setSessionPermissionMode(parent, 'read-only');
  confirmFullAccess.mockReturnValueOnce(new Promise((resolve) => (confirm = resolve)));
  const revoked = setSessionPermissionMode(parent, 'full');
  await setSessionPermissionMode(parent, 'approval');
  confirm(true);
  expect((await revoked).permissionMode).toBe('approval');
});

it('受限模型收到虚拟目录，现有消息中的宿主路径也会被替换', async () => {
  const id = (await newSession(null)).sessionId!;
  await setSessionPermissionMode(id, 'auto-approval');
  const privacy = chatSessionDirectory(id);
  const share = chatShareDirectory(id);
  const requests: RecordedRequest[] = [];
  const stop = server.onRequest((request) => requests.push(request));
  try {
    server.enqueue(reply('我看到了两个目录。'));
    await askSession(
      id,
      input(`核对 ${join(privacy, 'draft.txt')} 与 ${join(share, 'deliverable.txt')}`),
    );
    const context = JSON.stringify(requests.at(-1)?.body);
    expect(context).toContain('/privacy');
    expect(context).toContain('/share');
    expect(context).not.toContain('/project');
    expect(context).toContain('Mode: automatic approval');
    expect(context).not.toContain(JSON.stringify(privacy).slice(1, -1));
    expect(context).not.toContain(JSON.stringify(share).slice(1, -1));
    expect(context).not.toMatch(/[a-z]:\/privacy/i);
    expect(context).not.toContain('Pi documentation');
    expect(context).not.toContain('"name":"bash"');
  } finally {
    stop();
  }
});

it('聊天移入项目后使用项目提示，并追加当前项目的权限说明', async () => {
  const projectId = 'workspace-project';
  mkdirSync(join(root, 'project'));
  const id = (await newSession(null)).sessionId!;
  await setSessionPermissionMode(id, 'auto-approval');
  server.enqueue(reply('聊天准备就绪。'));
  await askSession(id, input('准备开始'));

  moveSession(id, projectId);
  server.enqueue(reply('项目准备就绪。'));
  await askSession(id, input('继续'));

  const request = server.requests.at(-1)!.body as {
    messages: { role: string; content: unknown }[];
    tools: unknown[];
  };
  const system = JSON.stringify(request.messages.filter(({ role }) => role === 'system'));
  expect(system).toContain('## Project workspace');
  expect(system).toContain('/project/report.md');
  expect(system).not.toMatch(/\/(share|privacy)\b/);
  const permission = JSON.stringify(
    request.messages.findLast(({ content }) =>
      JSON.stringify(content).includes('## Current permissions'),
    ),
  );
  expect(permission).toContain('Mode: automatic approval');
  expect(permission).toContain('Virtual working directory: /project');
  expect(permission).not.toMatch(/\/(share|privacy)\b/);
  expect(JSON.stringify(request.tools)).not.toMatch(/\/(share|privacy)\b/);
});

it('降权时停止完全访问的后台命令，保留正在回答的会话', async () => {
  const id = (await newSession(null)).sessionId!;
  writePermissionMode(id, 'full');
  const marker = 'delion-perm-sleep-marker';
  server.enqueue(backgroundBash(`sleep 20; echo ${marker}`));
  server.enqueue(reply('后台已起', 1500));
  const run = askSession(id, input('跑后台'));
  await vi.waitFor(() => expect(runningTasks(id)).toHaveLength(1), { timeout: 10_000 });
  const entry = live.get(id);
  expect((await setSessionPermissionMode(id, 'read-only')).permissionMode).toBe('read-only');
  expect(live.get(id)).toBe(entry);
  expect(sessionRunning(id)).toBe(true);
  await run;
  await vi.waitFor(() => expect(runningTasks(id)).toEqual([]), { timeout: 10_000 });
  if (process.platform !== 'win32') {
    const ps = spawnSync('ps', ['-eo', 'args='], { encoding: 'utf8' });
    expect(ps.stdout).not.toContain(marker);
  }
}, 30_000);

it('运行中和回合间切换权限时追加说明，并维持请求前缀', async () => {
  const id = (await newSession(null)).sessionId!;
  await setSessionPermissionMode(id, 'approval');
  const start = server.requests.length;
  const requests = () =>
    server.requests
      .slice(start)
      .map(
        ({ body }) => body as { messages: { role: string; content: unknown }[]; tools: unknown[] },
      );
  let approvalSignal: AbortSignal | undefined;
  approveFileChange.mockImplementationOnce(({ signal }) => {
    approvalSignal = signal;
    return new Promise((resolve) =>
      signal.addEventListener('abort', () => resolve({ approved: true }), { once: true }),
    );
  });
  server.enqueue({
    kind: 'sse',
    frames: [
      mockFrames.toolCallDelta({
        index: 0,
        id: 'pending-write',
        name: 'write',
        arguments: JSON.stringify({ path: '/share/pending.txt', content: 'pending' }),
      }),
      mockFrames.finishFrame('tool_calls'),
    ],
  });
  server.enqueue(reply('当前只读'));
  const run = askSession(id, input('写入文件'));
  await vi.waitFor(() => expect(approvalSignal).toBeDefined());
  const entry = live.get(id);
  expect((await setSessionPermissionMode(id, 'read-only')).permissionMode).toBe('read-only');
  expect(approvalSignal?.aborted).toBe(true);
  await run;
  expect(existsSync(join(chatShareDirectory(id), 'pending.txt'))).toBe(false);
  expect(live.get(id)).toBe(entry);

  const [first, second] = requests();
  expect(JSON.stringify(first!.messages)).toContain('Mode: request approval');
  expect(second!.messages.slice(0, first!.messages.length)).toEqual(first!.messages);
  expect(second!.tools).toEqual(first!.tools);
  expect(JSON.stringify(second!.messages.slice(first!.messages.length))).toContain(
    'Mode: read-only',
  );

  await setSessionPermissionMode(id, 'auto-approval');
  server.enqueue(reply('当前自动批准'));
  await askSession(id, input('查看状态'));
  const third = requests().at(-1)!;
  expect(live.get(id)).toBe(entry);
  expect(third.messages.slice(0, second!.messages.length)).toEqual(second!.messages);
  expect(third.tools).toEqual(second!.tools);
  expect(JSON.stringify(third.messages.slice(second!.messages.length))).toContain(
    'Mode: automatic approval',
  );
}, 30_000);

it.each([
  ['归档会话', (id: string) => updateSessionVisibility(id, { archived: true })],
  ['批量归档', () => archiveProjectSessions(null)],
] as const)('%s取消正在等待批准的写入', async (_label, archive) => {
  const id = (await newSession(null)).sessionId!;
  await setSessionPermissionMode(id, 'approval');
  const destination = join(chatShareDirectory(id), 'archived.txt');
  let approvalSignal: AbortSignal | undefined;
  approveFileChange.mockImplementationOnce(({ signal }) => {
    approvalSignal = signal;
    return new Promise((resolve) =>
      signal.addEventListener('abort', () => resolve({ approved: true }), { once: true }),
    );
  });
  server.enqueue({
    kind: 'sse',
    frames: [
      mockFrames.toolCallDelta({
        index: 0,
        id: 'archive-write',
        name: 'write',
        arguments: JSON.stringify({ path: '/share/archived.txt', content: 'pending' }),
      }),
      mockFrames.finishFrame('tool_calls'),
    ],
  });
  const run = askSession(id, input('写入测试文件'));
  await vi.waitFor(() => expect(approvalSignal).toBeDefined());
  archive(id);
  await run;
  expect(approvalSignal?.aborted).toBe(true);
  expect(existsSync(destination)).toBe(false);
  await expect(askSession(id, input('再次写入'))).rejects.toThrow('请先恢复已归档的会话');
});
