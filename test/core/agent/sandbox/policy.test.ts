import Database from 'better-sqlite3';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  scopedFile: vi.fn(),
  remoteExec: vi.fn(),
  disabledTools: vi.fn(() => new Set<string>()),
  globalSkills: [] as {
    name: string;
    description: string;
    enabled: boolean;
    path: string;
    disableModelInvocation?: boolean;
  }[],
  mcpDefinitions:
    vi.fn<
      () => ReturnType<
        (typeof import('../../../../src/core/capabilities/mcp'))['mcpToolDefinitions']
      >
    >(),
}));

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/nisyro-sandbox-policy' } }));
vi.mock('../../../../src/core/capabilities/skills', () => ({
  builtinSkillsDirectory: () => '/tmp/skills',
  ensureBuiltinSkills: () => {},
  effectiveDisabledSkills: () => new Set<string>(),
  globalSkillDirectories: () => ['/tmp/skills'],
  listGlobalSkills: () => state.globalSkills,
  readDisabledSkillPaths: () => new Set<string>(),
}));
vi.mock('../../../../src/core/capabilities/mcp', () => ({
  mcpToolDefinitions: state.mcpDefinitions,
}));
vi.mock('../../../../src/core/capabilities/tools', () => ({
  readDisabledTools: state.disabledTools,
  setBuiltinCapabilities: () => {},
}));
vi.mock('../../../../src/core/remote/helper', async (original) => ({
  ...(await original<typeof import('../../../../src/core/remote/helper')>()),
  helperSession: () => ({
    scopedFile: state.scopedFile,
    exec: state.remoteExec,
  }),
}));

vi.mock('../../../../src/core/agent/sandbox/confine', async (original) => ({
  ...(await original<typeof import('../../../../src/core/agent/sandbox/confine')>()),
  confine: vi.fn(async (argv: readonly string[]) => ({
    argv: [...argv],
    enforcement: 'full' as const,
    denialSignatures: [] as string[],
  })),
}));

import { registerCommandDomain } from '../../../../src/core/capabilities/commands';
import { workspaceDomain } from '../../../../src/modules/workspace/main/agent';
import { agentEnvironment } from '../../../../src/core/agent/environment';
import { confine, type ConfinedCommand } from '../../../../src/core/agent/sandbox/confine';
import { CommandOutput } from '../../../../src/core/agent/sandbox/command-output';
import { sandboxCommandTool } from '../../../../src/core/agent/sandbox/local-command';
import { scopedFileTools } from '../../../../src/core/agent/sandbox/scoped-files';
import { loadPi } from '../../../../src/core/agent/pi';
import {
  disposeSessionTasks,
  startBash,
  taskHistory,
  type TaskParent,
} from '../../../../src/core/agent/tasks/tasks';
import * as publicWeb from '../../../../src/core/capabilities/public-web-fetch';
import { saveWebSearchEntry } from '../../../../src/core/capabilities/web-search';
import { resolvePolicy, scopedDirectories } from '../../../../src/core/agent/sandbox/mode';
import { referenceFilePath } from '../../../../src/modules/chat/main/reference-file';
import { fileLinkKey } from '../../../../src/modules/chat/view/composer/reference-tokens';
import { hostPorts, type Approval, type ApprovalRequest } from '../../../../src/core/ports';
import { provideTestHostPorts } from '../../host-mock';
import {
  chatSessionDirectory,
  chatShareDirectory,
  insertSession,
  row,
  writePermissionMode,
} from '../../../../src/core/agent/session/store';

function modelPrompt(
  options: Awaited<ReturnType<ReturnType<typeof agentEnvironment>['sessionOptions']>>,
) {
  const { permissions, customTools, disabledTools, appendSystemPrompt } = options;
  const available = new Set(
    customTools.map(({ name }) => name).filter((name) => !disabledTools.includes(name)),
  );
  return [...appendSystemPrompt, permissions!.prompt(permissions!.mode, available)].join('\n');
}

const root = realpathSync(mkdtempSync(join(tmpdir(), 'nisyro-sandbox-policy-')));
const privatePath = (id: string) => chatSessionDirectory(id).replaceAll('\\', '/');
const sharedPath = (id: string) => chatShareDirectory(id).replaceAll('\\', '/');
const projectPath = () =>
  (hostPorts().projects.remoteOf('p1')?.path ?? hostPorts().projects.find('p1')!.path!).replaceAll(
    '\\',
    '/',
  );

const commandTools =
  process.platform === 'darwin' ||
  (process.platform === 'win32' && existsSync(join('.build', 'scopedfs', 'scopedfs.exe')))
    ? ['command']
    : [];
const canUseSandbox = existsSync(
  join('.build', 'scopedfs', process.platform === 'win32' ? 'scopedfs.exe' : 'scopedfs'),
);
let db: Database.Database;

type ApprovalHandler<K extends ApprovalRequest['kind']> = (
  request: Extract<ApprovalRequest, { kind: K }>,
) => Promise<Approval>;

function approvalHandlers(handlers: {
  command?: ApprovalHandler<'command'>;
  file?: ApprovalHandler<'file'>;
  tool?: ApprovalHandler<'tool'>;
}) {
  return async (request: ApprovalRequest) => {
    if (request.kind === 'command' && handlers.command) return handlers.command(request);
    if (request.kind === 'file' && handlers.file) return handlers.file(request);
    if (request.kind === 'tool' && handlers.tool) return handlers.tool(request);
    return { approved: false, reason: 'rejected' } as const;
  };
}

function database(approveFileChange?: ApprovalHandler<'file'>) {
  state.mcpDefinitions.mockResolvedValue([]);
  db = new Database(':memory:');
  db.exec(`
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY, project_id TEXT, cwd TEXT, file TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '新对话', title_temporary INTEGER NOT NULL DEFAULT 0,
      message_count INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0,
      pinned INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      provider_id TEXT, model TEXT, effort TEXT, parent_id TEXT
    );
    CREATE TABLE workspace_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE workspace_entries (
      id TEXT PRIMARY KEY, parent_id TEXT, name TEXT NOT NULL, kind TEXT NOT NULL,
      local_path TEXT, remote_id TEXT, updated_at TEXT NOT NULL
    );
  `);
  provideTestHostPorts({
    desktop: { ...hostPorts().desktop, approve: approvalHandlers({ file: approveFileChange }) },
    paths: {
      userData: () => join(root, 'user'),
      storage: () => join(root, 'storage'),
      home: () => join(root, 'home'),
      temp: () => join(root, 'tmp'),
      documents: () => root,
    },
    database: () => db,
    projects: {
      find: (id) => (id === 'p1' ? { name: '课题', path: join(root, 'project') } : null),
      local: () => [],
      remoteOf: () => null,
    },
  });
}

afterEach(() => {
  state.remoteExec.mockReset();
  vi.mocked(confine).mockReset();
  vi.mocked(confine).mockImplementation(async (argv: readonly string[]) => ({
    argv: [...argv],
    enforcement: 'full' as const,
    denialSignatures: [] as string[],
  }));
  state.scopedFile.mockReset();
  state.remoteExec.mockReset();
  state.mcpDefinitions.mockReset();
  state.disabledTools.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  db?.close();
});

describe('路径契约', () => {
  it('解析会话文件链接时保留真实路径', () => {
    expect(fileLinkKey('/data/chat-sessions/uuid/a.txt', '/data/chat-sessions/uuid', null)).toBe(
      '/data/chat-sessions/uuid/a.txt',
    );
    expect(fileLinkKey('src/a.ts', '/data/chat-sessions/uuid', null)).toBe(
      '/data/chat-sessions/uuid/src/a.ts',
    );
  });
});

it.skipIf(
  !existsSync(
    join('.build', 'scopedfs', process.platform === 'win32' ? 'scopedfs.exe' : 'scopedfs'),
  ),
)('完全访问的文件工具可以操作普通文件并跳过受保护文件', async () => {
  database();
  const id = insertSession(null);
  writePermissionMode(id, 'full');
  const cwd = chatShareDirectory(id);
  writeFileSync(join(cwd, '.env'), 'same term confidential');
  const { customTools } = await agentEnvironment().sessionOptions(null, cwd, { sessionId: id });
  const run = async (name: string, args: object) =>
    customTools
      .find((tool) => tool.name === name)!
      .execute('call', args, undefined, undefined, { cwd } as never);
  await run('write', { path: `${sharedPath(id)}/ordinary.txt`, content: 'same term public' });
  expect(await run('read', { path: `${sharedPath(id)}/ordinary.txt` })).toMatchObject({
    content: [{ text: 'same term public' }],
  });
  await expect(run('read', { path: `${sharedPath(id)}/.env` })).resolves.toMatchObject({
    isError: true,
  });
  await expect(
    run('write', { path: `${sharedPath(id)}/.env`, content: 'replacement' }),
  ).resolves.toMatchObject({ isError: true });
  await expect(
    run('command', {
      command: `"${process.execPath}" -e "process.stdout.write(require('node:fs').readFileSync(process.argv[1],'utf8'))" "${sharedPath(id)}/.env"`,
    }),
  ).resolves.toMatchObject({
    content: [{ text: expect.stringContaining('same term confidential') }],
  });
  const listing = await run('ls', { path: sharedPath(id) });
  expect(JSON.stringify(listing)).toContain('ordinary.txt');
  expect(JSON.stringify(listing)).not.toContain('.env');
  expect(readFileSync(join(cwd, '.env'), 'utf8')).toBe('same term confidential');
  const matches = JSON.stringify(
    await run('grep', { path: `${sharedPath(id)}`, pattern: 'same term' }),
  );
  expect(matches).toContain('same term public');
  expect(matches).not.toContain('same term confidential');
  process.env.NISYRO_ENV_PROBE = 'inherited';
  try {
    expect(
      await run('command', {
        command: `"${process.execPath}" -e "process.stdout.write(process.env.NISYRO_ENV_PROBE || 'missing')"`,
      }),
    ).toMatchObject({ content: [{ text: expect.stringContaining('inherited') }] });
  } finally {
    delete process.env.NISYRO_ENV_PROBE;
  }
});

it.skipIf(
  !existsSync(
    join('.build', 'scopedfs', process.platform === 'win32' ? 'scopedfs.exe' : 'scopedfs'),
  ),
)('完全访问可分页读取大文件', async () => {
  database();
  const id = insertSession(null);
  writePermissionMode(id, 'full');
  const cwd = chatShareDirectory(id);
  writeFileSync(join(cwd, 'large.txt'), 'first\nsecond\n' + 'record\n'.repeat(800_000));
  const { customTools } = await agentEnvironment().sessionOptions(null, cwd, { sessionId: id });
  const read = customTools.find(({ name }) => name === 'read')!;
  const page = (range: object) =>
    read.execute(
      'call',
      { path: `${sharedPath(id)}/large.txt`, ...range },
      undefined,
      undefined,
      {} as never,
    );
  await expect(page({ limit: 1 })).resolves.toMatchObject({
    structuredContent: { output: 'first\n', next: { offset: 2 } },
  });
  await expect(page({ offset: 2, limit: 1 })).resolves.toMatchObject({
    structuredContent: { output: 'second\n', next: { offset: 3 } },
  });
});

it('完全访问的原生命令可通过带引号的真实路径写入两个目录', async () => {
  database();
  const ports = hostPorts();
  provideTestHostPorts({ ...ports, paths: { ...ports.paths, bash: () => '' } });
  const id = insertSession(null);
  writePermissionMode(id, 'full');
  const { customTools } = await agentEnvironment().sessionOptions(null, `${privatePath(id)}`, {
    sessionId: id,
  });
  const command = customTools.find(({ name }) => name === 'command')!;
  const script = join(chatSessionDirectory(id), 'write.cjs');
  writeFileSync(
    script,
    `const fs = require('node:fs'); const path = require('node:path'); fs.writeFileSync(path.join(${JSON.stringify(privatePath(id))}, 'draft file.txt'), 'draft'); fs.writeFileSync(path.join(${JSON.stringify(sharedPath(id))}, 'final file.txt'), 'final');`,
  );
  const result = await command.execute(
    'call',
    { command: `"${process.execPath.replaceAll('\\', '/')}" "${script.replaceAll('\\', '/')}"` },
    undefined,
    undefined,
    {} as never,
  );
  expect(
    JSON.parse(result.content[0]!.type === 'text' ? result.content[0]!.text : '{}'),
  ).toMatchObject({ exitCode: 0 });
  expect(readFileSync(join(chatSessionDirectory(id), 'draft file.txt'), 'utf8')).toBe('draft');
  expect(readFileSync(join(chatShareDirectory(id), 'final file.txt'), 'utf8')).toBe('final');
});

it('受限项目按同一身份识别绝对路径和相对路径', async () => {
  database();
  const id = insertSession('p1');
  writePermissionMode(id, 'auto-approval');
  const dir = join(root, 'project');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'same.txt');
  writeFileSync(file, 'original');
  const { fileKey } = await agentEnvironment().sessionOptions('p1', `${projectPath()}`, {
    sessionId: id,
  });
  const key = fileKey!(file);
  expect(key).not.toBeNull();
  expect(fileKey!(`${projectPath()}/same.txt`)).toBe(key);
  expect(fileKey!('same.txt')).toBe(key);
});

it.skipIf(
  !existsSync(
    join('.build', 'scopedfs', process.platform === 'win32' ? 'scopedfs.exe' : 'scopedfs'),
  ),
)('子目录指令进入下一次模型请求后才允许操作该目录', async () => {
  database();
  const id = insertSession('p1');
  writePermissionMode(id, 'auto-approval');
  const dir = join(root, 'project', 'nested');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'AGENTS.override.md'), 'Nested instructions');
  const options = await agentEnvironment().sessionOptions('p1', `${projectPath()}`, {
    sessionId: id,
  });
  const write = options.customTools.find(({ name }) => name === 'write')!;
  const execute = async () =>
    write.execute(
      'call',
      { path: `${projectPath()}/nested/note.txt`, content: 'note' },
      undefined,
      undefined,
      {} as never,
    );
  await expect(execute()).rejects.toThrow(/instructions/);
  await expect(execute()).rejects.toThrow(/instructions/);
  expect(existsSync(join(dir, 'note.txt'))).toBe(false);
  expect(options.projectInstructions?.()).toContainEqual({
    path: `${projectPath()}/nested/AGENTS.override.md`,
    content: 'Nested instructions',
  });
  await execute();
  expect(readFileSync(join(dir, 'note.txt'), 'utf8')).toBe('note');
});

it('远程命令获批后在远端沙箱就地运行', async () => {
  database();
  const approveSandboxCommand = vi
    .fn()
    .mockResolvedValueOnce({ approved: false, reason: 'rejected' })
    .mockResolvedValueOnce({ approved: true });
  const host = hostPorts();
  provideTestHostPorts({
    ...host,
    desktop: { ...host.desktop, approve: approvalHandlers({ command: approveSandboxCommand }) },
    projects: {
      ...host.projects,
      remoteOf: () => ({
        id: 'p1',
        label: 'remote',
        path: '/srv/project',
        remoteId: 'ssh',
        target: { host: 'user@remote', port: 2222, keyPath: 'identity' },
      }),
    },
  });
  state.remoteExec.mockImplementation(
    async (_command: string, options: { onData?: (chunk: Buffer) => void }) => {
      options.onData?.(Buffer.from('staged'));
      return { code: 0, state: 'exited', lost: 0 };
    },
  );
  state.scopedFile.mockResolvedValue({ data: '' });
  const id = insertSession('p1');
  writePermissionMode(id, 'approval');
  const { customTools } = await agentEnvironment().sessionOptions('p1', `${projectPath()}`, {
    sessionId: id,
  });
  const tool = customTools.find(({ name }) => name === 'command')!;
  const execute = (command: string) =>
    tool.execute('call', { command }, undefined, undefined, {} as never);
  expect(await execute('cat note.txt')).toMatchObject({ isError: true });
  expect(state.remoteExec).not.toHaveBeenCalled();
  expect(await execute('cat note.txt')).toMatchObject({
    content: [{ text: JSON.stringify({ exitCode: 0, output: 'staged' }) }],
  });
  expect(approveSandboxCommand).toHaveBeenLastCalledWith({
    kind: 'command',
    session: id,
    command: 'cat note.txt',
    cwd: '/srv/project',
    remote: { host: 'user@remote', port: 2222 },
    sandbox: 'workspace-write',
    signal: expect.any(AbortSignal),
  });
  expect(state.remoteExec).toHaveBeenCalledExactlyOnceWith(
    'cat note.txt',
    expect.objectContaining({
      cwd: '/srv/project',
      sandbox: { mode: 'workspace-write', roots: ['/srv/project'] },
    }),
  );

  state.remoteExec.mockImplementationOnce(
    async (_command: string, options: { onData?: (chunk: Buffer) => void }) => {
      options.onData?.(Buffer.from('Permission denied'));
      return { code: 1, state: 'exited', lost: 0 };
    },
  );
  const fullCommand = sandboxCommandTool(row(id), 'full')!;
  const failure = await fullCommand.execute(
    'call',
    { command: 'cat note.txt' },
    undefined,
    undefined,
    {} as never,
  );
  expect(failure).toMatchObject({
    isError: true,
    content: [{ text: JSON.stringify({ exitCode: 1, output: 'Permission denied' }) }],
  });
  expect(state.remoteExec.mock.lastCall?.[1]).not.toHaveProperty('sandbox');
});

it.each([
  ['plan', 'read-only'],
  ['approval', 'workspace-write'],
  ['auto-approval', 'workspace-write'],
] as const)('%s 命令按解析出的沙箱模式就地运行', async (mode, sandbox) => {
  database();
  const approveSandboxCommand = vi.fn().mockResolvedValue({ approved: true });
  const host = hostPorts();
  provideTestHostPorts({
    ...host,
    desktop: { ...host.desktop, approve: approvalHandlers({ command: approveSandboxCommand }) },
  });
  const id = insertSession(null);
  writePermissionMode(id, mode);
  const { customTools } = await agentEnvironment().sessionOptions(null, `${privatePath(id)}`, {
    sessionId: id,
  });
  const tool = customTools.find(({ name }) => name === 'command')!;
  const result = await tool.execute(
    'call',
    { command: 'echo sandboxed' },
    undefined,
    undefined,
    {} as never,
  );
  const parsed = JSON.parse((result as { content: { text: string }[] }).content[0]!.text);
  expect(parsed).toMatchObject({ exitCode: 0 });
  expect(parsed.output).toContain('sandboxed');
  expect(vi.mocked(confine).mock.lastCall?.[1]).toMatchObject({ mode: sandbox });
  expect(approveSandboxCommand).toHaveBeenCalledTimes(mode === 'approval' ? 1 : 0);
});

it('完全访问不进入沙箱', async () => {
  database();
  const id = insertSession(null);
  writePermissionMode(id, 'full');
  const { customTools } = await agentEnvironment().sessionOptions(null, `${privatePath(id)}`, {
    sessionId: id,
  });
  const tool = customTools.find(({ name }) => name === 'command')!;
  const result = await tool.execute(
    'call',
    { command: 'echo direct' },
    undefined,
    undefined,
    {} as never,
  );
  const parsed = JSON.parse((result as { content: { text: string }[] }).content[0]!.text);
  expect(parsed).toMatchObject({ exitCode: 0 });
  expect(parsed.output).toContain('direct');
  expect(vi.mocked(confine)).not.toHaveBeenCalled();
});

it('审查只读任务只允许前台只读 git 或 gh 查询', async () => {
  database();
  const id = insertSession(null);
  writePermissionMode(id, 'full');
  const cwd = chatSessionDirectory(id);
  execFileSync('git', ['init', '-q'], { cwd });
  writeFileSync(join(cwd, 'tracked.txt'), 'changed');
  const parent: TaskParent = {
    id,
    readOnly: true,
    publish: () => {},
    deliver: async () => {},
  };
  const tool = sandboxCommandTool(row(id), 'full', parent)!;
  const execute = (command: string, extra: object = {}) =>
    tool.execute('call', { command, ...extra }, undefined, undefined, {} as never);
  const output = (result: { content: { type: string; text?: string }[] }) =>
    JSON.parse(
      result.content.flatMap((block) => (block.type === 'text' ? [block.text ?? ''] : [])).join(''),
    ) as { output?: string; error?: string };
  const blockedWrite = await execute('echo written > tracked.txt');
  expect(blockedWrite).toMatchObject({ isError: true });
  expect(output(blockedWrite).error).toContain('read-only');
  expect(readFileSync(join(cwd, 'tracked.txt'), 'utf8')).toBe('changed');
  const blockedMutation = await execute('git add tracked.txt');
  expect(output(blockedMutation).error).toContain('read-only');
  const blockedBackground = await execute('git status', { background: true });
  expect(output(blockedBackground).error).toContain('read-only');
  const status = await execute('git status --short');
  expect(status.isError).not.toBe(true);
  expect(output(status).output).toContain('?? tracked.txt');
});

it('受限命令保留代理环境变量', async () => {
  database();
  const id = insertSession(null);
  writePermissionMode(id, 'auto-approval');
  process.env.HTTPS_PROXY = 'http://127.0.0.1:7890';
  try {
    const { customTools } = await agentEnvironment().sessionOptions(null, `${privatePath(id)}`, {
      sessionId: id,
    });
    const result = await customTools
      .find(({ name }) => name === 'command')!
      .execute(
        'call',
        {
          command: `"${process.execPath}" -e "process.stdout.write(process.env.HTTPS_PROXY || 'missing')"`,
        },
        undefined,
        undefined,
        {} as never,
      );
    expect(JSON.stringify(result)).toContain('http://127.0.0.1:7890');
  } finally {
    delete process.env.HTTPS_PROXY;
  }
});

it('逐次升权要求理由并只影响这一次调用', async () => {
  database();
  const approveSandboxCommand = vi.fn().mockResolvedValue({ approved: true });
  const host = hostPorts();
  provideTestHostPorts({
    ...host,
    desktop: { ...host.desktop, approve: approvalHandlers({ command: approveSandboxCommand }) },
  });
  const id = insertSession(null);
  writePermissionMode(id, 'auto-approval');
  const { customTools } = await agentEnvironment().sessionOptions(null, `${privatePath(id)}`, {
    sessionId: id,
  });
  const tool = customTools.find(({ name }) => name === 'command')!;
  const execute = (input: object) => tool.execute('call', input, undefined, undefined, {} as never);
  expect(
    JSON.stringify(
      await execute({ command: 'echo hi', sandbox_permissions: 'danger-full-access' }),
    ),
  ).toContain('SANDBOX_ESCALATION_INVALID_ARGUMENT');
  expect(
    JSON.stringify(
      await execute({
        command: 'echo hi',
        sandbox_permissions: 'read-only',
        justification: '更窄',
      }),
    ),
  ).toContain('SANDBOX_ESCALATION_INVALID_ARGUMENT');
  approveSandboxCommand.mockResolvedValueOnce({
    approved: false,
    reason: 'rejected',
    note: '不要越界',
  });
  expect(
    JSON.stringify(
      await execute({
        command: 'echo hi',
        sandbox_permissions: 'danger-full-access',
        justification: '需要写入工作区外的配置',
      }),
    ),
  ).toContain('SANDBOX_ESCALATION_REJECTED');
  expect(approveSandboxCommand).toHaveBeenLastCalledWith(
    expect.objectContaining({
      kind: 'command',
      escalation: { mode: 'danger-full-access', justification: '需要写入工作区外的配置' },
    }),
  );
  using _log = vi.spyOn(console, 'error').mockImplementation(() => {});
  approveSandboxCommand.mockRejectedValueOnce(new Error('Desktop approval failed'));
  const unavailable = await execute({
    command: 'echo escalated',
    sandbox_permissions: 'danger-full-access',
    justification: '需要写入工作区外的配置',
  });
  expect(unavailable).toMatchObject({ isError: true });
  expect(JSON.stringify(unavailable)).toContain('SANDBOX_ESCALATION_UNAVAILABLE');
  const escalated = await execute({
    command: 'echo escalated',
    sandbox_permissions: 'danger-full-access',
    justification: '需要写入工作区外的配置',
  });
  const parsed = JSON.parse((escalated as { content: { text: string }[] }).content[0]!.text);
  expect(parsed).toMatchObject({ exitCode: 0 });
  expect(parsed.output).toContain('escalated');
  expect(vi.mocked(confine)).not.toHaveBeenCalled();
});

it('准备沙箱时取消命令会清理资源且不启动进程', async () => {
  database();
  const id = insertSession(null);
  const tool = sandboxCommandTool(row(id), 'auto-approval')!;
  const started = Promise.withResolvers<void>();
  const prepared = Promise.withResolvers<ConfinedCommand>();
  const cleanup = vi.fn();
  vi.mocked(confine).mockImplementationOnce(() => {
    started.resolve();
    return prepared.promise;
  });
  const marker = join(privatePath(id), 'command-started');
  const cancellation = new AbortController();
  const execution = tool.execute(
    'call',
    { command: 'echo test' },
    cancellation.signal,
    undefined,
    {} as never,
  );
  await started.promise;
  const reason = new Error('Command cancelled');
  const rejected = expect(execution).rejects.toBe(reason);
  cancellation.abort(reason);
  prepared.resolve({
    argv: [
      process.execPath,
      '-e',
      "require('node:fs').writeFileSync(process.argv[1], 'started')",
      marker,
    ],
    enforcement: 'full',
    denialSignatures: [],
    cleanup,
  });
  await rejected;
  expect(cleanup).toHaveBeenCalledOnce();
  expect(existsSync(marker)).toBe(false);
});

it('本地命令的标准错误包含拒绝标记时才提示升权', async () => {
  database();
  const host = hostPorts();
  provideTestHostPorts({ ...host, desktop: { ...host.desktop, approve: approvalHandlers({}) } });
  const id = insertSession(null);
  writePermissionMode(id, 'auto-approval');
  const { customTools } = await agentEnvironment().sessionOptions(null, `${privatePath(id)}`, {
    sessionId: id,
  });
  const command = {
    argv: [process.execPath, '-e', "process.stdout.write('Access is denied.\\n');process.exit(1)"],
    enforcement: 'partial' as const,
    denialSignatures: ['access is denied'],
  };
  vi.mocked(confine)
    .mockResolvedValueOnce(command)
    .mockResolvedValueOnce({
      ...command,
      argv: [
        process.execPath,
        '-e',
        "process.stderr.write('Access is denied.\\n');process.exit(1)",
      ],
    });
  const tool = customTools.find(({ name }) => name === 'command')!;
  const execute = () =>
    tool.execute('call', { command: 'touch ../x' }, undefined, undefined, {} as never);
  const normalFailure = await execute();
  expect(normalFailure).toMatchObject({ isError: true });
  expect(JSON.stringify(normalFailure)).not.toContain('SANDBOX_DENIED');
  const text = JSON.stringify(await execute());
  expect(text).toContain('SANDBOX_DENIED');
  expect(text).toContain('[sandbox: file access denied under workspace-write mode]');
  expect(text).toContain('sandbox_permissions');
});

it('请求批准提供联网和连接器，拒绝和取消均不调用连接器', async () => {
  registerCommandDomain(workspaceDomain);
  database();
  const host = hostPorts();
  const approveToolAction = vi
    .fn<ApprovalHandler<'tool'>>()
    .mockResolvedValueOnce({ approved: false, reason: 'rejected', note: '改用草稿' })
    .mockImplementationOnce(async () => {
      cancellation.abort();
      return { approved: true };
    })
    .mockResolvedValueOnce({ approved: true });
  const cancellation = new AbortController();
  provideTestHostPorts({
    ...host,
    desktop: { ...host.desktop, approve: approvalHandlers({ tool: approveToolAction }) },
  });
  const call = vi.fn().mockResolvedValue({
    ok: true,
    result: { text: 'done' },
    source: { name: 'Mailbox' },
    links: [],
  });
  state.mcpDefinitions.mockResolvedValue([
    {
      type: 'function',
      function: { name: 'mail_send', description: 'Send mail', parameters: { type: 'object' } },
      source: { name: 'Mailbox', domain: 'mail.example.test' },
      approvalKey: 'mailbox:mail_send',
      execute: call,
    },
  ]);
  const id = insertSession(null);
  writePermissionMode(id, 'approval');
  const options = await agentEnvironment().sessionOptions(null, `${privatePath(id)}`, {
    sessionId: id,
  });
  const { customTools } = options;
  const prompt = modelPrompt(options);
  expect(prompt).toContain('Mode: request approval');
  expect(prompt).toContain('Every shell command asks before it runs');
  expect(customTools.map((tool) => tool.name)).toEqual(
    expect.arrayContaining(['download_file', 'web_search', 'web_fetch', 'mail_send', 'nisyro']),
  );
  expect(customTools.map((tool) => tool.name)).not.toContain('bash');
  const send = customTools.find(({ name }) => name === 'mail_send')!;
  const payload = { address: 'person@example.test', body: 'Hello' };
  const execute = (signal?: AbortSignal) =>
    send.execute('1', payload, signal, undefined, {} as never);
  expect(await execute()).toMatchObject({
    isError: true,
    content: [{ text: 'The operation did not run. User note: 改用草稿' }],
  });
  expect(await execute(cancellation.signal)).toMatchObject({ isError: true });
  expect(call).not.toHaveBeenCalled();
  expect(await execute()).toMatchObject({ content: [{ text: 'done' }] });
  expect(call).toHaveBeenCalledExactlyOnceWith(payload, expect.any(AbortSignal));
  expect(approveToolAction).toHaveBeenLastCalledWith(
    expect.objectContaining({
      session: id,
      fields: expect.arrayContaining([{ label: '连接器', value: 'Mailbox (mail.example.test)' }]),
    }),
  );
  expect(approveToolAction.mock.lastCall?.[0].grant?.keys).toEqual(['mailbox:mail_send']);
  await expect(
    customTools
      .find(({ name }) => name === 'nisyro')!
      .execute('call', { command: 'list_workspace_entries' }, undefined, undefined, {} as never),
  ).resolves.toMatchObject({ isError: true });
  expect(approveToolAction.mock.lastCall?.[0].grant?.keys).toEqual([
    'nisyro:list_workspace_entries',
  ]);
  approveToolAction.mockClear();
  const denied = await customTools
    .find(({ name }) => name === 'nisyro')!
    .execute('call', { command: 'unlisted_command' }, undefined, undefined, {} as never);
  expect(denied).toMatchObject({ isError: true });
  expect(approveToolAction).not.toHaveBeenCalled();
});

it.each(['plan', 'approval', 'auto-approval', 'full'] as const)(
  '%s 可以用应用提供的网页搜索和抓取',
  async (mode) => {
    database();
    const host = hostPorts();
    const approve = vi.fn().mockResolvedValue({ approved: true });
    provideTestHostPorts({ ...host, desktop: { ...host.desktop, approve } });
    const page = () => new Response('Test page', { headers: { 'content-type': 'text/plain' } });
    vi.spyOn(publicWeb, 'fetchPublicWebPage').mockImplementation(async () => page());
    vi.stubGlobal(
      'fetch',
      vi.fn(async (target: URL | string) =>
        new URL(target).hostname === 'search.example'
          ? Response.json({ results: [{ title: 'Search result', url: 'https://page.example/' }] })
          : page(),
      ),
    );
    saveWebSearchEntry({ name: 'Search', provider: 'custom', url: 'https://search.example/' });
    const id = insertSession(null);
    writePermissionMode(id, mode);
    const { customTools } = await agentEnvironment().sessionOptions(null, `${privatePath(id)}`, {
      sessionId: id,
    });
    const run = (name: string, input: object) =>
      customTools
        .find((tool) => tool.name === name)!
        .execute('call', input, undefined, undefined, {} as never);
    await expect(run('web_search', { query: 'Nisyro' })).resolves.toMatchObject({
      content: [{ text: expect.stringContaining('Search result') }],
    });
    await expect(run('web_fetch', { url: 'https://page.example/' })).resolves.toMatchObject({
      content: [{ text: expect.stringContaining('Test page') }],
    });
    expect(approve).toHaveBeenCalledTimes(mode === 'approval' ? 2 : 0);
    if (mode === 'approval') {
      expect(approve.mock.calls[0]?.[0].grant?.keys).toEqual(['web-search']);
      expect(approve.mock.calls[1]?.[0].grant?.keys).toEqual(['web-fetch:https://page.example']);
    }
  },
);

it.each(['auto-approval', 'plan'] as const)(
  '%s 的联网与连接器调用按模式决定是否批准',
  async (mode) => {
    database();
    const host = hostPorts();
    const approveToolAction = vi.fn().mockResolvedValue({ approved: false, reason: 'rejected' });
    const fetch = vi.fn(async () =>
      Response.json({
        results: [{ title: 'Result', url: 'https://page.example/', content: 'Text' }],
      }),
    );
    vi.stubGlobal('fetch', fetch);
    provideTestHostPorts({
      ...host,
      desktop: { ...host.desktop, approve: approvalHandlers({ tool: approveToolAction }) },
    });
    saveWebSearchEntry({ name: 'Search', provider: 'custom', url: 'https://search.example/' });
    const execute = vi.fn().mockResolvedValue({
      ok: true,
      result: { text: 'read result' },
      source: { name: 'Connector' },
      links: [],
    });
    state.mcpDefinitions.mockResolvedValue(
      ['read_item', 'update_item'].map((name) => ({
        type: 'function',
        function: { name, description: name, parameters: {} },
        source: { name: 'Connector' },
        approvalKey: `connector:${name}`,
        readOnly: name === 'read_item',
        execute,
      })),
    );
    const id = insertSession(null);
    writePermissionMode(id, mode);
    const { customTools } = await agentEnvironment().sessionOptions(null, `${privatePath(id)}`, {
      sessionId: id,
    });
    const run = (name: string, input: unknown) =>
      customTools
        .find((tool) => tool.name === name)!
        .execute('call', input, undefined, undefined, {} as never);
    await expect(run('web_search', { query: 'Nisyro' })).resolves.toMatchObject({
      content: [{ text: expect.stringContaining('Result') }],
    });
    await expect(run('read_item', {})).resolves.toMatchObject({
      content: [{ text: 'read result' }],
    });
    if (mode === 'plan') expect(execute).toHaveBeenNthCalledWith(1, {}, undefined, true);
    else expect(execute).toHaveBeenNthCalledWith(1, {}, undefined);
    if (mode === 'auto-approval')
      await expect(run('update_item', {})).resolves.toMatchObject({
        content: [{ text: 'read result' }],
      });
    else expect(customTools.some(({ name }) => name === 'update_item')).toBe(false);
    const fetched = run('web_fetch', { url: 'http://127.0.0.1/' });
    if (mode === 'auto-approval')
      await expect(fetched).resolves.toMatchObject({
        content: [{ text: expect.stringContaining('Result') }],
      });
    else await expect(fetched).rejects.toThrow('Network access not approved');
    expect(approveToolAction).toHaveBeenCalledTimes(mode === 'plan' ? 1 : 0);
    expect(execute).toHaveBeenCalledTimes(mode === 'auto-approval' ? 2 : 1);
    expect(fetch).toHaveBeenCalledTimes(mode === 'auto-approval' ? 2 : 1);
  },
);

it.each([
  ['plan', true],
  ['approval', false],
  ['auto-approval', false],
  ['full', false],
] as const)('%s 只向 MCP 请求该模式可用的工具', async (mode, managedOnly) => {
  database();
  const id = insertSession(null);
  writePermissionMode(id, mode);
  await agentEnvironment().sessionOptions(null, `${privatePath(id)}`, { sessionId: id });
  expect(state.mcpDefinitions).toHaveBeenCalledExactlyOnceWith(managedOnly);
});

it.skipIf(
  !existsSync(
    join('.build', 'scopedfs', process.platform === 'win32' ? 'scopedfs.exe' : 'scopedfs'),
  ),
)('自动批准工作目录增改和只读命令，外部授权只能新建，删除需要审批', async () => {
  database();
  const host = hostPorts();
  const external = mkdtempSync(join(realpathSync('.build'), 'auto-approval-'));
  const existing = join(external, 'existing.txt');
  const created = join(external, 'created.txt');
  const competing = join(external, 'competing.txt');
  writeFileSync(existing, 'original');
  const grants = new Set<string>();
  const approveToolAction = vi.fn<ApprovalHandler<'tool'>>(async ({ grant, fields }) => {
    const key = grant?.keys[0];
    if (!key) return { approved: false, reason: 'rejected' };
    if (fields[0]?.value === competing) writeFileSync(competing, 'concurrent');
    grants.add(key);
    return { approved: true };
  });
  const approveSandboxCommand = vi.fn().mockResolvedValue({ approved: false, reason: 'rejected' });
  provideTestHostPorts({
    ...host,
    desktop: {
      ...host.desktop,
      approve: approvalHandlers({ tool: approveToolAction, command: approveSandboxCommand }),
    },
  });
  const id = insertSession(null);
  writePermissionMode(id, 'auto-approval');
  const { customTools } = await agentEnvironment().sessionOptions(null, `${privatePath(id)}`, {
    sessionId: id,
  });
  const run = (name: string, input: unknown) =>
    customTools
      .find((tool) => tool.name === name)!
      .execute('call', input, undefined, undefined, {} as never);
  try {
    await expect(
      run('write', { path: `${sharedPath(id)}/a.txt`, content: 'original' }),
    ).resolves.toMatchObject({ content: [{ text: `${sharedPath(id)}/a.txt` }] });
    await expect(
      run('edit', { path: `${sharedPath(id)}/a.txt`, oldText: 'original', newText: 'changed' }),
    ).resolves.toMatchObject({ content: [{ text: `${sharedPath(id)}/a.txt` }] });
    await expect(run('mkdir', { path: `${privatePath(id)}/subfolder` })).resolves.toMatchObject({
      content: [{ text: `${privatePath(id)}/subfolder` }],
    });
    const command = `echo changed > ${sharedPath(id)}/a.txt`;
    const executed = await run('command', { command });
    const parsed = JSON.parse((executed as { content: { text: string }[] }).content[0]!.text);
    expect(parsed).toMatchObject({ exitCode: 0 });
    expect(readFileSync(join(chatShareDirectory(id), 'a.txt'), 'utf8')).toContain('changed');
    expect(approveSandboxCommand).not.toHaveBeenCalled();
    expect(approveToolAction).not.toHaveBeenCalled();
    await expect(run('delete', { path: `${sharedPath(id)}/a.txt` })).resolves.toMatchObject({
      isError: true,
    });
    expect(readFileSync(join(chatShareDirectory(id), 'a.txt'), 'utf8')).toContain('changed');
    await expect(run('write', { path: existing, content: 'overwrite' })).resolves.toMatchObject({
      isError: true,
    });
    await expect(run('write', { path: created, content: 'new' })).resolves.toMatchObject({
      content: [{ text: created }],
    });
    await expect(run('write', { path: competing, content: 'overwrite' })).resolves.toMatchObject({
      isError: true,
    });
    expect(grants.size).toBe(1);
    expect(readFileSync(existing, 'utf8')).toBe('original');
    expect(readFileSync(created, 'utf8')).toBe('new');
    expect(readFileSync(competing, 'utf8')).toBe('concurrent');
    approveToolAction.mockResolvedValueOnce({ approved: true });
    await expect(
      run('edit', { path: existing, oldText: 'original', newText: 'approved' }),
    ).resolves.toMatchObject({ content: [{ text: existing }] });
    await expect(
      run('edit', { path: existing, oldText: 'approved', newText: 'unapproved' }),
    ).resolves.toMatchObject({ isError: true });
    expect(readFileSync(existing, 'utf8')).toBe('approved');
  } finally {
    rmSync(external, { recursive: true, force: true });
  }
});

it.skipIf(
  !existsSync(
    join('.build', 'scopedfs', process.platform === 'win32' ? 'scopedfs.exe' : 'scopedfs'),
  ),
)('并发编辑同一文件时每次修改都保留', async () => {
  database();
  const id = insertSession(null);
  writePermissionMode(id, 'auto-approval');
  const { customTools } = await agentEnvironment().sessionOptions(null, `${privatePath(id)}`, {
    sessionId: id,
  });
  const edit = customTools.find((tool) => tool.name === 'edit')!;
  const lines = Array.from({ length: 8 }, (_, index) => `line-${index}`);
  writeFileSync(join(chatShareDirectory(id), 'shared.txt'), lines.join('\n'));
  await Promise.all(
    lines.map((line) =>
      edit.execute(
        'call',
        { path: `${sharedPath(id)}/shared.txt`, oldText: line, newText: line.toUpperCase() },
        undefined,
        undefined,
        {} as never,
      ),
    ),
  );
  expect(readFileSync(join(chatShareDirectory(id), 'shared.txt'), 'utf8')).toBe(
    lines.map((line) => line.toUpperCase()).join('\n'),
  );
});

it.each(['auto-approval', 'approval'] as const)(
  '%s 模式下 SSH 文件修改在批准前不会发给远端',
  async (mode) => {
    database();
    const host = hostPorts();
    const approveFileChange = vi
      .fn<ApprovalHandler<'file'>>()
      .mockResolvedValue({ approved: false, reason: 'rejected' });
    provideTestHostPorts({
      ...host,
      desktop: { ...host.desktop, approve: approvalHandlers({ file: approveFileChange }) },
      projects: {
        ...host.projects,
        remoteOf: () => ({
          id: 'p1',
          label: 'remote',
          path: '/srv/project',
          remoteId: 'ssh',
          target: { host: 'user@remote' },
        }),
      },
    });
    const id = insertSession('p1');
    writePermissionMode(id, mode);
    state.scopedFile.mockResolvedValue({ error: '无法读取文件' });
    const { customTools } = await agentEnvironment().sessionOptions('p1', `${projectPath()}`, {
      sessionId: id,
    });
    state.scopedFile.mockClear();
    state.scopedFile.mockResolvedValue({ entries: ['source.txt'], limited: true });
    const run = (name: string, input: unknown) =>
      customTools
        .find((tool) => tool.name === name)!
        .execute('call', input, undefined, undefined, {} as never);
    await expect(run('ls', { path: `${projectPath()}` })).resolves.toMatchObject({
      content: [{ text: JSON.stringify({ entries: ['source.txt'], limited: true }) }],
    });
    for (const name of ['write', 'edit', 'delete', 'mkdir']) {
      await expect(
        run(name, {
          path: `${projectPath()}/source.txt`,
          content: 'after',
          oldText: 'before',
          newText: 'after',
        }),
      ).resolves.toMatchObject({ isError: true });
    }
    await expect(
      run('write', { path: `${projectPath()}/other.txt`, content: 'after' }),
    ).resolves.toMatchObject({ isError: true });
    const [write, edit, removal, mkdir, otherFile] = approveFileChange.mock.calls.map(
      ([request]) => request,
    );
    expect(write?.grant?.keys).toHaveLength(1);
    expect(edit?.grant?.keys).toHaveLength(1);
    expect(otherFile?.grant?.keys).toHaveLength(1);
    expect(
      new Set([write?.grant?.keys[0], edit?.grant?.keys[0], otherFile?.grant?.keys[0]]).size,
    ).toBe(3);
    expect(removal?.grant).toBeUndefined();
    expect(write?.grant?.directory?.key).toEqual(expect.any(String));
    expect(write?.grant?.directory?.key).toBe(otherFile?.grant?.directory?.key);
    expect(write?.grant?.directory?.key).not.toBe(edit?.grant?.directory?.key);
    expect(write?.grant?.directory?.key).not.toBe(mkdir?.grant?.directory?.key);
    if (mode === 'approval') {
      expect(
        state.scopedFile.mock.calls.filter(([, request]) => request.action !== 'instructions'),
      ).toEqual([
        ['/srv/project', expect.objectContaining({ action: 'ls' }), expect.any(AbortSignal)],
      ]);
    }
  },
);

describe('受限普通对话', () => {
  it.skipIf(!canUseSandbox)('grep、find 与 ls 用 next.offset 继续读取余下的结果', async () => {
    database();
    const id = insertSession(null);
    writePermissionMode(id, 'auto-approval');
    const dir = sharedPath(id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'a.txt'), 'needle\nneedle\n');
    writeFileSync(join(dir, 'b.txt'), 'needle\n');
    const { tools } = scopedFileTools(row(id), await loadPi(), 'auto-approval');
    const call = (name: string, params: object) =>
      tools
        .find((tool) => tool.name === name)!
        .execute('call', params, undefined, undefined, {} as never);
    const page = async (name: string, params: object) =>
      JSON.parse(
        ((await call(name, params)) as { content: { text: string }[] }).content[0]!.text,
      ) as { matches?: unknown[]; entries?: string[]; limited: boolean; next?: { offset: number } };
    const first = await page('grep', { path: dir, pattern: 'needle', limit: 2 });
    expect(first).toMatchObject({ limited: true, next: { offset: 2 } });
    expect(first.matches).toHaveLength(2);
    const rest = await page('grep', {
      path: dir,
      pattern: 'needle',
      limit: 2,
      offset: first.next!.offset,
    });
    expect(rest.limited).toBe(false);
    expect(rest.next).toBeUndefined();
    expect(rest.matches).toHaveLength(1);
    const listed = await page('ls', { path: dir, limit: 1 });
    expect(listed).toMatchObject({ entries: ['a.txt'], limited: true, next: { offset: 1 } });
    const second = await page('ls', { path: dir, offset: listed.next!.offset });
    expect(second).toMatchObject({ entries: ['b.txt'], limited: false });
    expect(second.next).toBeUndefined();
  });

  it.skipIf(!canUseSandbox)(
    'read recognizes supported images by signature and rejects other binary files',
    async () => {
      database();
      const id = insertSession(null);
      writePermissionMode(id, 'auto-approval');
      const dir = sharedPath(id);
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, 'shot.bin'),
        Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOQi1oAAAGyARnBUHQ0AAAAAElFTkSuQmCC',
          'base64',
        ),
      );
      const png = readFileSync(join(dir, 'shot.bin'));
      writeFileSync(join(dir, 'notes.png'), 'first line\nsecond line');
      writeFileSync(join(dir, 'formats.txt'), 'header\nGIF89a');
      writeFileSync(join(dir, 'mislabeled.jpg'), png);
      writeFileSync(join(dir, 'blob.dat'), Uint8Array.of(0, 1, 2, 255, 254));
      const { tools } = scopedFileTools(row(id), await loadPi(), 'auto-approval');
      const read = (name: string, range: object = {}) =>
        tools
          .find((tool) => tool.name === 'read')!
          .execute('call', { path: join(dir, name), ...range }, undefined, undefined, {} as never);
      expect(await read('shot.bin')).toMatchObject({
        content: expect.arrayContaining([
          expect.objectContaining({ type: 'image', mimeType: 'image/png' }),
        ]),
      });
      expect(await read('notes.png', { offset: 2 })).toMatchObject({
        structuredContent: { output: 'second line' },
      });
      for (const range of [{ offset: 2 }, { byteOffset: 7 }])
        expect(await read('formats.txt', range)).toMatchObject({
          structuredContent: { output: 'GIF89a' },
        });
      expect(await read('mislabeled.jpg')).toMatchObject({
        content: expect.arrayContaining([
          expect.objectContaining({ type: 'image', mimeType: 'image/png' }),
        ]),
      });
      expect(await read('blob.dat')).toMatchObject({ isError: true });
      expect(await read('blob.dat', { inspect: { view: 'lines' } })).toMatchObject({
        isError: true,
      });
      expect(await read('notes.png', { inspect: { view: 'lines', limit: 1 } })).toMatchObject({
        structuredContent: { truncated: true, next: { inspect: { offset: 11 } } },
      });
    },
  );

  it.skipIf(!canUseSandbox).each(['plan', 'full'] as const)(
    'SSH 会话的本机输出仍通过本机文件工具读取：%s',
    async (mode) => {
      database();
      const ports = hostPorts();
      provideTestHostPorts({
        ...ports,
        projects: {
          ...ports.projects,
          remoteOf: () => ({
            id: 'p1',
            label: 'SSH project',
            remoteId: 'r1',
            path: '/srv/project',
            target: { host: 'example.com' },
          }),
        },
      });
      const id = insertSession('p1');
      writePermissionMode(id, mode);
      const taskId = startBash(
        { id, publish: () => {}, deliver: async () => {} },
        'build',
        async (_command, options) => {
          options.onData(Buffer.from('build result\n'));
          return { status: 'completed', exitCode: 0 };
        },
      );
      try {
        await vi.waitFor(() => expect(taskHistory(id)[0]?.status).toBe('completed'));
        const path = taskHistory(id).find((task) => task.id === taskId)!.full_output_path!;
        const { tools } = scopedFileTools(row(id), await loadPi(), mode);
        const call = (name: string, params: object) =>
          tools
            .find((tool) => tool.name === name)!
            .execute('call', params, undefined, undefined, {} as never);
        expect(await call('read', { path })).toMatchObject({
          structuredContent: { output: 'build result\n' },
        });
        expect(await call('grep', { path, pattern: 'build result' })).toMatchObject({
          content: [{ text: expect.stringContaining('build result') }],
        });
        expect(await call('ls', { path: dirname(path) })).toMatchObject({
          content: [{ text: JSON.stringify({ entries: [basename(path)], limited: false }) }],
        });
        expect(state.scopedFile).not.toHaveBeenCalled();
      } finally {
        await disposeSessionTasks(id);
      }
    },
  );

  it.skipIf(!canUseSandbox).each(['plan', 'approval', 'auto-approval', 'full'] as const)(
    '已保存输出在所有只读工具间共享会话授权：%s',
    async (mode) => {
      database();
      const id = insertSession(null);
      const otherId = insertSession(null);
      writePermissionMode(id, mode);
      writePermissionMode(otherId, mode);
      const content = 'build failed at the start\n' + 'details\n'.repeat(1000) + 'done\n';
      const taskId = startBash(
        { id, publish: () => {}, deliver: async () => {} },
        'build',
        async (_command, options) => {
          options.onData(Buffer.from(content));
          return { status: 'failed', exitCode: 1 };
        },
      );
      try {
        await vi.waitFor(() => expect(taskHistory(id)[0]?.status).toBe('failed'));
        const path = taskHistory(id).find((task) => task.id === taskId)!.full_output_path!;
        const saved = new CommandOutput(id);
        saved.append(Buffer.from('build failed at the start\n' + 'details\n'.repeat(2500)));
        const savedPath = (await saved.result()).full_output_path!;
        const tools = async (sessionId: string) => {
          const options = await agentEnvironment().sessionOptions(null, privatePath(sessionId), {
            sessionId,
          });
          return (name: string, params: object) =>
            options.customTools
              .find((tool) => tool.name === name)!
              .execute('call', params, undefined, undefined, {} as never);
        };
        const run = await tools(id);
        const other = await tools(otherId);
        for (const log of [path, savedPath]) {
          const normalized = log.replaceAll('\\', '/');
          expect(await run('read', { path: log, limit: 1 })).toMatchObject({
            structuredContent: { output: 'build failed at the start\n', truncated: true },
          });
          expect(await run('grep', { path: log, pattern: '^build failed' })).toMatchObject({
            content: [
              {
                text: JSON.stringify({
                  matches: [{ path: normalized, line: 1, text: 'build failed at the start' }],
                  limited: false,
                }),
              },
            ],
          });
          expect(await run('ls', { path: dirname(log) })).toMatchObject({
            content: [{ text: JSON.stringify({ entries: [basename(log)], limited: false }) }],
          });
          expect(await run('find', { path: dirname(log), pattern: '*.log' })).toMatchObject({
            content: [{ text: JSON.stringify({ matches: [normalized], limited: false }) }],
          });
          if (mode !== 'plan')
            expect(await run('write', { path: log, content: 'replacement' })).toMatchObject({
              isError: true,
            });
          for (const name of ['read', 'grep', 'ls', 'find']) {
            expect(
              await other(name, {
                path: name === 'read' || name === 'grep' ? log : dirname(log),
                pattern: '.*',
              }),
            ).toMatchObject({ isError: true });
          }
        }
      } finally {
        await disposeSessionTasks(id);
      }
    },
  );

  it.skipIf(commandTools.length === 0)(
    '默认项目会话加载项目规则及技能描述，并可分页读取完整命令输出',
    async () => {
      database();
      const project = join(root, 'project');
      mkdirSync(project, { recursive: true });
      const rules = 'Use project naming rules.';
      const source = join(project, 'CLAUDE.md');
      const globalRules = 'Use global rules.';
      const globalSource = join(root, 'home', '.agents', 'AGENTS.md');
      mkdirSync(dirname(globalSource), { recursive: true });
      writeFileSync(globalSource, globalRules);
      const skillDir = join(project, '.agents', 'skills', 'test-skill');
      const skillPath = join(skillDir, 'SKILL.md');
      const replacementDir = join(dirname(skillDir), 'new-skill');
      const skill =
        '---\nname: test-skill\ndescription: Validate project files\n---\nRead the test fixtures.\n';
      mkdirSync(skillDir, { recursive: true });
      writeFileSync(source, rules);
      writeFileSync(skillPath, skill);
      const imagePath = join(project, 'pixel.png');
      writeFileSync(
        imagePath,
        Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOQi1oAAAGyARnBUHQ0AAAAAElFTkSuQmCC',
          'base64',
        ),
      );
      try {
        const full = 'start\n' + 'detail\n'.repeat(29_000) + 'end\n';
        writeFileSync(join(project, 'build.log'), full);
        state.globalSkills = [
          {
            name: 'global-skill',
            description: 'Use the global workflow',
            enabled: true,
            path: join(root, 'home', '.nisyro', 'skills', 'global-skill', 'SKILL.md'),
          },
          {
            name: 'hidden-global-skill',
            description: 'Never advertised workflow',
            enabled: true,
            path: join(root, 'home', '.nisyro', 'skills', 'hidden-global-skill', 'SKILL.md'),
            disableModelInvocation: true,
          },
        ];
        const id = insertSession('p1');
        const options = await agentEnvironment().sessionOptions('p1', `${projectPath()}`, {
          sessionId: id,
        });
        expect(options.scopedResources?.agentsFiles).toEqual([
          { path: globalSource, content: globalRules },
          { path: `${projectPath()}/CLAUDE.md`, content: rules },
        ]);
        const skillPrompt = await options.scopedResources?.skillPrompt(128000);
        expect(skillPrompt).toContain('Validate project files');
        expect(skillPrompt).not.toContain('Read the test fixtures.');
        expect(skillPrompt).toContain('Use the global workflow');
        expect(skillPrompt).toContain(state.globalSkills[0]!.path);
        expect(skillPrompt).not.toContain('Never advertised workflow');
        const call = (name: string, params: unknown) =>
          options.customTools
            .find((tool) => tool.name === name)!
            .execute('call', params, undefined, undefined, {} as never);
        await expect(call('read_skill', { name: 'test-skill' })).resolves.toMatchObject({
          content: [{ text: skill }],
        });
        state.globalSkills[0]!.enabled = false;
        const replacement = skill
          .replaceAll('test-skill', 'new-skill')
          .replace('Validate project files', 'Check new files');
        mkdirSync(replacementDir);
        writeFileSync(join(replacementDir, 'SKILL.md'), replacement);
        rmSync(skillPath);
        const refreshed = await options.scopedResources?.skillPrompt(128000);
        expect(refreshed).toContain('Check new files');
        expect(refreshed).not.toContain('Validate project files');
        expect(refreshed).not.toContain('Use the global workflow');
        await expect(call('read_skill', { name: 'new-skill' })).resolves.toMatchObject({
          content: [{ text: replacement }],
        });
        await expect(call('read', { path: `${projectPath()}/pixel.png` })).resolves.toMatchObject({
          content: expect.arrayContaining([
            expect.objectContaining({ type: 'image', mimeType: 'image/png' }),
          ]),
        });
        vi.mocked(confine).mockResolvedValue({
          argv: [
            process.execPath,
            '-e',
            `process.stdout.write(require('node:fs').readFileSync(${JSON.stringify(join(project, 'build.log'))},'utf8'))`,
          ],
          enforcement: 'full',
          denialSignatures: [],
        });
        const command = await call('command', { command: 'emit the log' });
        const response = command.content[0]!;
        if (response.type !== 'text') throw new Error('Expected a text command result');
        const result = JSON.parse(response.text);
        expect(result.exitCode).toBe(0);
        expect(result.output.trimEnd()).toMatch(/end$/);
        expect(result.output).not.toContain('start\n');
        expect(result.full_output_path).toContain('command-output');
        const firstPage = await call('read', { path: result.full_output_path, limit: 2 });
        expect(firstPage).toMatchObject({
          details: { next: { offset: 3 } },
          content: [{ text: expect.stringMatching(/^start\ndetail\n[\s\S]*"offset":3/) }],
          structuredContent: { output: 'start\ndetail\n', truncated: true, next: { offset: 3 } },
        });
        const nextPage = await call('read', {
          path: result.full_output_path,
          offset: 3,
          limit: 30_000,
        });
        expect(nextPage.structuredContent).toMatchObject({
          output: 'detail\n'.repeat(28_571),
          truncated: true,
          next: { offset: 28_574 },
        });
        const { next } = nextPage.details as { next: { offset: number } };
        const rest = await call('read', {
          path: result.full_output_path,
          offset: next.offset,
          limit: 10_000,
        });
        expect(rest.structuredContent).toMatchObject({ truncated: false, next: null });
        expect(
          [firstPage, nextPage, rest]
            .map((page) => (page.structuredContent as { output: string }).output)
            .join(''),
        ).toBe(full);
        expect(await call('read', { path: result.full_output_path, byteOffset: 0 })).toMatchObject({
          structuredContent: {
            output: full.slice(0, 200_000),
            truncated: true,
            next: { byteOffset: 200_000 },
          },
        });
        vi.mocked(confine).mockResolvedValue({
          argv: [
            process.execPath,
            '-e',
            "process.stdout.write('start\\ndetail\\n');process.exit(1)",
          ],
          enforcement: 'full',
          denialSignatures: [],
        });
        const partial = await call('command', { command: 'emit partial output' });
        const partialText = partial.content[0]!;
        if (partialText.type !== 'text') throw new Error('Expected a text command result');
        expect(JSON.parse(partialText.text)).toMatchObject({
          exitCode: 1,
          output: 'start\ndetail\n',
        });
      } finally {
        state.globalSkills = [];
        rmSync(source);
        rmSync(globalSource);
        rmSync(skillPath, { force: true });
        rmSync(join(replacementDir, 'SKILL.md'), { force: true });
        rmSync(imagePath);
        rmSync(join(project, 'build.log'), { force: true });
      }
    },
  );

  it('默认受限，共享目录名不是会话 id，子会话共用父目录', async () => {
    database();
    const id = insertSession(null);
    const share = chatShareDirectory(id);
    expect(share.replaceAll('\\', '/')).toMatch(new RegExp(`/chat-share/${id}$`));
    const child = '22222222-2222-4222-8222-222222222222';
    db.prepare(
      'INSERT INTO sessions (id, cwd, file, parent_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(child, row(id).cwd, '', id, 'x', 'x');
    const parentPlan = resolvePolicy(row(id));
    const childPlan = resolvePolicy(row(child));
    const parentRoots = scopedDirectories(row(id));
    expect(parentPlan).toMatchObject({ mode: 'auto-approval' });
    expect(childPlan).toMatchObject({ mode: 'auto-approval' });
    expect(parentPlan.cwd).toBe(parentRoots[0]?.host);
    expect(childPlan.cwd).toBe(parentPlan.cwd);
    expect(parentRoots[1]?.host).toBe(realpathSync(share).replaceAll('\\', '/'));
    expect(scopedDirectories(row(child))).toEqual(parentRoots);
  });

  it('计划模式提供探索工具并保持会话真实路径', async () => {
    database();
    const id = insertSession(null);
    writePermissionMode(id, 'plan');
    const options = await agentEnvironment().sessionOptions(null, `${privatePath(id)}`, {
      sessionId: id,
    });
    const names = options.customTools.map((tool) => tool.name).sort();
    expect(names).toEqual(
      expect.arrayContaining([
        'find',
        'grep',
        'ls',
        'read',
        'read_skill',
        'command',
        'session_read',
        'session_search',
        'nisyro',
        'web_search',
        'web_fetch',
      ]),
    );
    expect(
      names.some((name) => ['write', 'edit', 'mkdir', 'delete', 'download_file'].includes(name)),
    ).toBe(false);
    const nisyro = options.customTools.find(({ name }) => name === 'nisyro')!;
    await expect(
      nisyro.execute('call', { command: 'remove_entry' }, undefined, undefined, {} as never),
    ).resolves.toMatchObject({ isError: true });
    const prompt = modelPrompt(options);
    expect(prompt).toContain(`${privatePath(id)}`);
    expect(prompt).toContain(`${sharedPath(id)}`);
    expect(prompt).not.toContain(`${projectPath()}`);
    expect(prompt).toContain('Mode: plan');
    expect(prompt).toContain('Retry only after identifying a concrete correction');
    expect(prompt).not.toContain('Use download_file');
    expect(prompt).toContain(id);
    expect(prompt).not.toContain('NISYRO_COMMAND');
    expect(prompt).toContain(privatePath(id));
  });

  it('模型提示只推荐当前启用的命令和联网工具', async () => {
    database();
    state.disabledTools.mockReturnValue(new Set(['command', 'web_search']));
    const id = insertSession(null);
    writePermissionMode(id, 'plan');
    const options = await agentEnvironment().sessionOptions(null, `${privatePath(id)}`, {
      sessionId: id,
    });
    const prompt = modelPrompt(options);
    expect(prompt).toContain('Prefer web_fetch for web queries');
    expect(prompt).not.toContain('web_search');
    expect(prompt).not.toContain('## Commands and the file sandbox');
    expect(prompt).not.toContain('rg --files');
  });

  it('完全访问和项目默认权限共用命令入口和真实工作目录', async () => {
    database();
    const id = insertSession(null);
    writePermissionMode(id, 'full');
    const full = await agentEnvironment().sessionOptions(null, row(id).cwd!, {
      sessionId: id,
    });
    expect(resolvePolicy(row(id)).cwd).toBe(privatePath(id));
    expect(modelPrompt(full)).toContain(`Working directory: ${privatePath(id)}`);
    expect(modelPrompt(full)).toContain(privatePath(id));
    const names = full.customTools.map(({ name }) => name);
    expect(names).toEqual(expect.arrayContaining(['command', 'nisyro', 'web_search', 'web_fetch']));
    expect(names).not.toContain('bash');
    db.prepare(
      `INSERT INTO workspace_entries (id, name, kind, local_path, updated_at) VALUES ('p1', '课题', 'project', ?, 'x')`,
    ).run(join(root, 'project'));
    mkdirSync(join(root, 'project'), { recursive: true });
    const projectId = insertSession('p1');
    expect(resolvePolicy(row(projectId)).mode).toBe('auto-approval');
    const writable = await agentEnvironment().sessionOptions('p1', `${projectPath()}`, {
      sessionId: projectId,
    });
    expect(writable.customTools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining(['read', 'write', 'edit', 'delete', 'web_search', 'command']),
    );
    expect(scopedDirectories(row(projectId)).map(({ host }) => host)).toEqual([`${projectPath()}`]);
  });

  it('未获得用户批准时不写入共享目录', async () => {
    database();
    const id = insertSession(null);
    writePermissionMode(id, 'approval');
    const options = await agentEnvironment().sessionOptions(null, `${privatePath(id)}`, {
      sessionId: id,
    });
    const write = options.customTools.find((tool) => tool.name === 'write')!;
    const result = await write.execute(
      '1',
      { path: `${sharedPath(id)}/note.txt`, content: 'hello' },
      undefined,
      undefined,
      {} as never,
    );
    expect(result).toMatchObject({ isError: true });
  });

  it.skipIf(commandTools.length === 0)(
    '原始二进制文件经批准下载至私有目录，模型只收到真实路径',
    async () => {
      database();
      const host = hostPorts();
      const data = Uint8Array.of(0x50, 0x4b, 0, 255, 129);
      const fetch = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(null, {
            status: 302,
            headers: { location: 'https://files.example.test/object' },
          }),
        )
        .mockResolvedValueOnce(new Response(data));
      vi.stubGlobal('fetch', fetch);
      const approveToolAction = vi
        .fn()
        .mockResolvedValueOnce({ approved: false, reason: 'rejected' })
        .mockResolvedValueOnce({ approved: true })
        .mockResolvedValueOnce({ approved: true });
      provideTestHostPorts({
        ...host,
        desktop: { ...host.desktop, approve: approvalHandlers({ tool: approveToolAction }) },
      });
      const id = insertSession(null);
      writePermissionMode(id, 'approval');
      const options = await agentEnvironment().sessionOptions(null, `${privatePath(id)}`, {
        sessionId: id,
      });
      const { customTools } = options;
      const download = customTools.find(({ name }) => name === 'download_file')!;
      const input = {
        url: 'https://drive.example.test/export',
        path: `${privatePath(id)}/原件.docx`,
      };
      const execute = (url = input.url) =>
        download.execute('1', { ...input, url }, undefined, undefined, {} as never);
      expect(await execute()).toMatchObject({ isError: true });
      expect(fetch).not.toHaveBeenCalled();
      expect(approveToolAction.mock.calls[0]?.[0].grant?.keys).toEqual(['download-file']);
      const redirected = 'https://files.example.test/object';
      expect(await execute()).toMatchObject({
        content: [{ text: JSON.stringify({ redirect: redirected }) }],
      });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(await execute(redirected)).toMatchObject({ content: [{ text: input.path }] });
      expect(readFileSync(join(chatSessionDirectory(id), '原件.docx'))).toEqual(Buffer.from(data));
      expect(modelPrompt(options)).toContain(privatePath(id));
    },
  );

  it('命令获批后在会话目录就地读取真实文件', async () => {
    database();
    const approveSandboxCommand = vi
      .fn()
      .mockResolvedValueOnce({ approved: false, reason: 'rejected' })
      .mockResolvedValueOnce({ approved: true });
    const host = hostPorts();
    provideTestHostPorts({
      ...host,
      desktop: { ...host.desktop, approve: approvalHandlers({ command: approveSandboxCommand }) },
    });
    const id = insertSession(null);
    writePermissionMode(id, 'approval');
    writeFileSync(join(chatShareDirectory(id), 'input.txt'), 'approved input');
    const tools = (
      await agentEnvironment().sessionOptions(null, `${privatePath(id)}`, {
        sessionId: id,
      })
    ).customTools;
    const command = tools.find(({ name }) => name === 'command')!;
    const params = {
      command: `"${process.execPath}" -e "process.stdout.write(require('node:fs').readFileSync(process.argv[1],'utf8'))" "${sharedPath(id)}/input.txt"`,
    };
    const execute = () => command.execute('call', params, undefined, undefined, {} as never);
    expect(await execute()).toMatchObject({ isError: true });
    const allowed = await execute();
    const parsed = JSON.parse((allowed as { content: { text: string }[] }).content[0]!.text);
    expect(parsed).toMatchObject({ exitCode: 0 });
    expect(parsed.output).toContain('approved input');
    expect(approveSandboxCommand).toHaveBeenCalledTimes(2);
    expect(vi.mocked(confine).mock.lastCall?.[1]).toMatchObject({
      mode: 'workspace-write',
      cwd: privatePath(id),
    });
  });

  it
    .skipIf(
      !existsSync(
        join('.build', 'scopedfs', process.platform === 'win32' ? 'scopedfs.exe' : 'scopedfs'),
      ),
    )
    .each(['plan', 'approval', 'auto-approval', 'full'] as const)(
    '外部普通文件与搜索共用只读权限，凭据和其他会话目录保持隔离：%s',
    async (mode) => {
      database();
      const directory = mkdtempSync(join(realpathSync('.build'), 'ambient-read-'));
      const file = join(directory, 'normal.txt');
      const credential = join(directory, '.env');
      const other = chatShareDirectory(insertSession(null));
      const otherFile = join(other, 'private.txt');
      const protectedDirectory = join(directory, 'private-data');
      mkdirSync(protectedDirectory);
      const protectedFile = join(protectedDirectory, 'private.txt');
      try {
        writeFileSync(file, 'ordinary file');
        writeFileSync(credential, 'secret');
        writeFileSync(otherFile, 'private');
        writeFileSync(protectedFile, 'ordinary private');
        const ports = hostPorts();
        provideTestHostPorts({
          ...ports,
          paths: { ...ports.paths, userData: () => protectedDirectory },
        });
        const id = insertSession(null);
        writePermissionMode(id, mode);
        const { customTools } = await agentEnvironment().sessionOptions(
          null,
          `${privatePath(id)}`,
          {
            sessionId: id,
          },
        );
        const run = (name: string, path: string) =>
          customTools
            .find((tool) => tool.name === name)!
            .execute(
              'call',
              { path, pattern: name === 'find' ? '*.txt' : 'ordinary' },
              undefined,
              undefined,
              {} as never,
            );
        expect(await run('read', file)).toMatchObject({ content: [{ text: 'ordinary file' }] });
        expect(await run('ls', directory)).toMatchObject({
          content: [{ text: JSON.stringify({ entries: ['normal.txt'], limited: false }) }],
        });
        expect(await run('grep', file)).toMatchObject({
          content: [{ text: expect.stringContaining('ordinary file') }],
        });
        expect(await run('grep', directory)).toMatchObject({
          content: [
            {
              text: JSON.stringify({
                matches: [{ path: file.replaceAll('\\', '/'), line: 1, text: 'ordinary file' }],
                limited: false,
              }),
            },
          ],
        });
        expect(await run('find', directory)).toMatchObject({
          content: [
            { text: JSON.stringify({ matches: [file.replaceAll('\\', '/')], limited: false }) },
          ],
        });
        expect(await run('read', credential)).toMatchObject({ isError: true });
        expect(await run('read', otherFile)).toMatchObject({ isError: true });
        for (const name of ['read', 'grep', 'ls', 'find']) {
          expect(
            await run(
              name,
              name === 'read' || name === 'grep' ? protectedFile : protectedDirectory,
            ),
          ).toMatchObject({ isError: true });
        }
        if (mode === 'approval' || mode === 'auto-approval')
          expect(await run('write', file)).toMatchObject({ isError: true });
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(
    !existsSync(
      join('.build', 'scopedfs', process.platform === 'win32' ? 'scopedfs.exe' : 'scopedfs'),
    ),
  )('每次单独批准写入，共享目录和私有目录分开', async () => {
    const approve = vi
      .fn()
      .mockResolvedValueOnce({ approved: true })
      .mockResolvedValueOnce({ approved: false, reason: 'rejected' })
      .mockResolvedValueOnce({ approved: true })
      .mockResolvedValueOnce({ approved: false, reason: 'rejected' })
      .mockResolvedValueOnce({ approved: true });
    database(approve);
    const id = insertSession(null);
    writePermissionMode(id, 'approval');
    const tools = (
      await agentEnvironment().sessionOptions(null, `${privatePath(id)}`, {
        sessionId: id,
      })
    ).customTools;
    const write = tools.find(({ name }) => name === 'write')!;
    const read = tools.find(({ name }) => name === 'read')!;
    const run = (tool: typeof write, params: object) =>
      tool.execute('call', params, undefined, undefined, {} as never);
    expect(
      await run(write, { path: `${sharedPath(id)}/deliverable.txt`, content: 'approved' }),
    ).toMatchObject({ content: [{ text: `${sharedPath(id)}/deliverable.txt` }] });

    expect(
      await run(write, { path: `${sharedPath(id)}/deliverable.txt`, content: 'overwrite' }),
    ).toMatchObject({ isError: true });
    expect(
      await run(write, { path: `${sharedPath(id)}/../other.txt`, content: 'outside' }),
    ).toMatchObject({
      isError: true,
    });
    expect(await run(read, { path: `${sharedPath(id)}/deliverable.txt` })).toMatchObject({
      content: [{ text: 'approved' }],
    });
    expect(await run(read, { path: `${privatePath(id)}/deliverable.txt` })).toMatchObject({
      isError: true,
    });
    const mkdir = tools.find(({ name }) => name === 'mkdir')!;
    const remove = tools.find(({ name }) => name === 'delete')!;
    const share = chatShareDirectory(id);
    await expect(run(mkdir, { path: `${sharedPath(id)}/reports` })).resolves.toMatchObject({
      content: [{ text: `${sharedPath(id)}/reports` }],
    });
    expect(existsSync(join(share, 'reports'))).toBe(true);
    await expect(run(remove, { path: `${sharedPath(id)}/deliverable.txt` })).resolves.toMatchObject(
      {
        isError: true,
      },
    );
    expect(readFileSync(join(share, 'deliverable.txt'), 'utf8')).toBe('approved');
    await expect(run(remove, { path: `${sharedPath(id)}/deliverable.txt` })).resolves.toMatchObject(
      {
        content: [{ text: `${sharedPath(id)}/deliverable.txt` }],
      },
    );
    expect(hostPorts().desktop.trash).toHaveBeenCalledWith(join(share, 'deliverable.txt'));
    expect(approve).toHaveBeenCalledTimes(5);
  });

  it.skipIf(
    !existsSync(
      join('.build', 'scopedfs', process.platform === 'win32' ? 'scopedfs.exe' : 'scopedfs'),
    ),
  )('默认权限可直接写入本地项目，无法访问普通聊天目录', async () => {
    const approve = vi.fn().mockResolvedValue({ approved: false, reason: 'rejected' });
    database();
    const host = hostPorts();
    provideTestHostPorts({ ...host, desktop: { ...host.desktop, approve } });
    const project = join(root, 'project');
    mkdirSync(project, { recursive: true });
    const id = insertSession('p1');
    const options = await agentEnvironment().sessionOptions('p1', `${projectPath()}`, {
      sessionId: id,
    });
    const write = options.customTools.find(({ name }) => name === 'write')!;
    const writeTo = (path: string) =>
      write.execute('call', { path, content: 'project' }, undefined, undefined, {} as never);
    expect(await writeTo(`${projectPath()}/code.txt`)).toMatchObject({
      content: [{ text: `${projectPath()}/code.txt` }],
    });
    expect(await writeTo(`${sharedPath(id)}/code.txt`)).toMatchObject({ isError: true });
    expect(await writeTo(`${projectPath()}/../outside.txt`)).toMatchObject({ isError: true });
    expect(readFileSync(join(project, 'code.txt'), 'utf8')).toBe('project');
    expect(approve).not.toHaveBeenCalled();
  });

  it('主进程只能打开聊天目录内的链接目标', () => {
    database();
    const id = insertSession(null);
    mkdirSync(join(root, 'user'), { recursive: true });
    mkdirSync(join(root, 'home'), { recursive: true });
    const secret = join(root, 'user', 'nisyro.db');
    writeFileSync(secret, 'secret');
    const link = join(chatShareDirectory(id), 'outside');
    symlinkSync(join(root, 'user'), link, process.platform === 'win32' ? 'junction' : 'dir');
    const note = join(root, 'home', 'note.txt');
    writeFileSync(note, 'ext');
    expect(() => referenceFilePath(id, secret)).toThrow(
      'The path is outside the current workspace.',
    );
    expect(() => referenceFilePath(id, `${sharedPath(id)}/outside/nisyro.db`)).toThrow(
      'The link is outside the current workspace.',
    );
    expect(() => referenceFilePath(id, `${privatePath(id)}/../../etc/passwd`)).toThrow();
    expect(() => referenceFilePath(id, note)).toThrow('The path is outside the current workspace.');
    const shared = join(chatShareDirectory(id), 'shared.txt');
    writeFileSync(shared, 'shared');
    expect(referenceFilePath(id, `${sharedPath(id)}/shared.txt`)).toBe(realpathSync(shared));
  });
});
