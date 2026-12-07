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
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  scopedCommand: vi.fn(),
  scopedFile: vi.fn(),
  executeDomain: vi.fn(async () => ({})),
  remoteExec: vi.fn(),
  disabledTools: vi.fn(() => new Set<string>()),
  globalSkills: [] as { name: string; description: string; enabled: boolean; path: string }[],
  mcpDefinitions:
    vi.fn<
      () => ReturnType<
        (typeof import('../../../../src/core/capabilities/mcp'))['mcpToolDefinitions']
      >
    >(),
}));

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/delion-sandbox-policy' } }));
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
vi.mock('../../../../src/core/capabilities/command-server', () => ({
  executeDomainCommand: state.executeDomain,
}));
vi.mock('../../../../src/core/capabilities/tools', () => ({
  readDisabledTools: state.disabledTools,
  setBuiltinCapabilities: () => {},
}));
vi.mock('../../../../src/core/remote/helper', async (original) => ({
  ...(await original<typeof import('../../../../src/core/remote/helper')>()),
  helperSession: () => ({
    scopedCommand: state.scopedCommand,
    scopedFile: state.scopedFile,
    exec: state.remoteExec,
  }),
}));

import { agentEnvironment } from '../../../../src/core/agent/environment';
import * as publicWeb from '../../../../src/core/capabilities/public-web-fetch';
import { saveWebSearchEntry } from '../../../../src/core/capabilities/web-search';
import { launchPlan, scopedDirectories } from '../../../../src/core/agent/sandbox/mode';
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

const root = realpathSync(mkdtempSync(join(tmpdir(), 'delion-sandbox-policy-')));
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
    ? ['sandbox_command']
    : [];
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
    return { approved: false } as const;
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
  state.scopedCommand.mockReset();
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
    run('sandbox_command', { command: `cat ${sharedPath(id)}/.env` }),
  ).resolves.toMatchObject({
    isError: true,
  });
  const listing = await run('sandbox_command', { command: `ls -la ${sharedPath(id)}` });
  expect(JSON.stringify(listing)).toContain('ordinary.txt');
  expect(JSON.stringify(listing)).not.toContain('.env');
  expect(readFileSync(join(cwd, '.env'), 'utf8')).toBe('same term confidential');
  const matches = JSON.stringify(
    await run('grep', { path: `${sharedPath(id)}`, pattern: 'same term' }),
  );
  expect(matches).toContain('same term public');
  expect(matches).not.toContain('same term confidential');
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
  const command = customTools.find(({ name }) => name === 'sandbox_command')!;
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

it('远程命令获批后进入 SSH 隔离器并接收项目文件副本', async () => {
  database();
  const approveSandboxCommand = vi
    .fn()
    .mockResolvedValueOnce({ approved: false })
    .mockResolvedValueOnce({ approved: true });
  const host = hostPorts();
  const target = { host: 'user@remote' };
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
        target,
      }),
    },
  });
  state.scopedFile.mockResolvedValue({ data: Buffer.from('staged').toString('base64') });
  state.scopedCommand.mockResolvedValue({ exitCode: 0, output: 'staged' });
  const id = insertSession('p1');
  writePermissionMode(id, 'approval');
  const { customTools } = await agentEnvironment().sessionOptions('p1', `${projectPath()}`, {
    sessionId: id,
  });
  state.scopedFile.mockClear();
  const tool = customTools.find(({ name }) => name === 'sandbox_command')!;
  const params = { command: 'exec /bin/cat inputs/1', files: [`${projectPath()}/note.txt`] };
  const execute = () => tool.execute('call', params, undefined, undefined, {} as never);
  expect(await execute()).toMatchObject({ isError: true });
  expect(state.scopedFile.mock.calls.some(([, request]) => request.action === 'read')).toBe(false);
  expect(state.scopedCommand).not.toHaveBeenCalled();
  expect(state.remoteExec).not.toHaveBeenCalled();
  expect(await execute()).toMatchObject({
    content: [{ text: JSON.stringify({ exitCode: 0, output: 'staged' }) }],
  });
  expect(approveSandboxCommand).toHaveBeenLastCalledWith({
    ...params,
    kind: 'command',
    remote: target.host,
    session: id,
    signal: expect.any(AbortSignal),
  });
  expect(state.scopedFile).toHaveBeenCalledWith(
    '/srv/project',
    expect.objectContaining({ action: 'read', path: 'note.txt' }),
    expect.any(AbortSignal),
  );
  expect(state.scopedCommand).toHaveBeenCalledExactlyOnceWith(
    params.command,
    [Buffer.from('staged')],
    expect.any(AbortSignal),
  );
  expect(state.remoteExec).not.toHaveBeenCalled();
});

it.each(['auto-approval', 'plan'] as const)('%s 直接运行只读命令并拦截写入', async (mode) => {
  database();
  const approveSandboxCommand = vi.fn().mockResolvedValue({ approved: false });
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
        target: { host: 'user@remote' },
      }),
    },
  });
  state.remoteExec.mockImplementation(async (_command, { onData }) => {
    onData(Buffer.from('src/a.ts:1:TODO'));
    return { code: 0, state: 'exited', lost: 0 };
  });
  state.scopedFile.mockResolvedValue({
    matches: [{ path: 'src/a.ts', line: 1, text: 'TODO' }],
    limited: true,
    skippedFiles: 1,
  });
  const id = insertSession('p1');
  writePermissionMode(id, mode);
  const options = await agentEnvironment().sessionOptions('p1', `${projectPath()}`, {
    sessionId: id,
  });
  const { customTools } = options;
  const prompt = modelPrompt(options);
  state.scopedFile.mockClear();
  expect(prompt).toContain('the SSH project host (Linux)');
  expect(prompt).toContain(`Working directory: ${projectPath()}`);
  expect(prompt).toContain('git status --short');
  expect(prompt).toContain('/srv/project');
  expect(prompt).not.toContain('user@remote');
  const tool = customTools.find(({ name }) => name === 'sandbox_command')!;
  const execute = (command: string) =>
    tool.execute('call', { command }, undefined, undefined, {} as never);
  expect(await execute(`grep -rn TODO ${projectPath()}/src | head -n 5`)).toMatchObject({
    content: [
      {
        text: expect.stringContaining('"searchLimited":true,"skippedFiles":1'),
      },
    ],
  });
  expect(await execute('git log --oneline -5')).toMatchObject({
    content: [{ text: JSON.stringify({ exitCode: 0, output: 'src/a.ts:1:TODO' }) }],
  });
  expect(await execute('gh pr checks 123 | grep -F TODO | head -n 5')).toMatchObject({
    content: [{ text: JSON.stringify({ exitCode: 0, output: 'src/a.ts:1:TODO' }) }],
  });
  expect(approveSandboxCommand).not.toHaveBeenCalled();
  expect(await execute('gh pr merge 123')).toMatchObject({ isError: true });
  expect(await execute('git push')).toMatchObject({ isError: true });
  expect(await execute('git diff --output=report.txt')).toMatchObject({ isError: true });
  if (mode === 'auto-approval') {
    expect(approveSandboxCommand).toHaveBeenCalledWith(
      expect.objectContaining({ command: 'gh pr merge 123' }),
    );
    expect(approveSandboxCommand).toHaveBeenCalledTimes(3);
  } else {
    expect(approveSandboxCommand).not.toHaveBeenCalled();
  }
  expect(state.remoteExec).toHaveBeenCalledTimes(2);
  expect(state.scopedFile).toHaveBeenCalledWith(
    '/srv/project',
    expect.objectContaining({ action: 'grep', path: 'src' }),
    expect.any(AbortSignal),
  );
});

it('curl HEAD 重定向到非公开地址前再次检查权限', async () => {
  database();
  const host = hostPorts();
  const approveToolAction = vi
    .fn()
    .mockResolvedValueOnce({ approved: true })
    .mockResolvedValueOnce({ approved: false });
  const approveSandboxCommand = vi.fn();
  provideTestHostPorts({
    ...host,
    desktop: {
      ...host.desktop,
      approve: approvalHandlers({ tool: approveToolAction, command: approveSandboxCommand }),
    },
  });
  const fetch = vi
    .fn()
    .mockResolvedValue(
      new Response(null, { status: 302, headers: { location: 'http://127.0.0.2/private' } }),
    );
  vi.stubGlobal('fetch', fetch);
  const id = insertSession(null);
  const { customTools } = await agentEnvironment().sessionOptions(null, `${privatePath(id)}`, {
    sessionId: id,
  });
  const tool = customTools.find(({ name }) => name === 'sandbox_command')!;
  const result = await tool.execute(
    'call',
    { command: 'curl -sIL https://127.0.0.1/' },
    undefined,
    undefined,
    {} as never,
  );
  expect(result).toMatchObject({ isError: true });
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    expect.any(URL),
    expect.objectContaining({ method: 'HEAD', redirect: 'manual' }),
  );
  expect(approveToolAction).toHaveBeenCalledTimes(2);
  expect(approveSandboxCommand).not.toHaveBeenCalled();
});

it.each(['plan', 'auto-approval', 'approval'] as const)(
  '%s 对 HTTP 读取、下载和写入应用同一解析结果',
  async (mode) => {
    database();
    const host = hostPorts();
    const approveSandboxCommand = vi.fn().mockResolvedValue({ approved: false });
    provideTestHostPorts({
      ...host,
      desktop: { ...host.desktop, approve: approvalHandlers({ command: approveSandboxCommand }) },
    });
    const fetch = vi
      .spyOn(publicWeb, 'fetchPublicWebPage')
      .mockImplementation(
        async () => new Response('response\n', { headers: { 'content-type': 'text/plain' } }),
      );
    const id = insertSession(null);
    writePermissionMode(id, mode);
    const { customTools } = await agentEnvironment().sessionOptions(null, `${privatePath(id)}`, {
      sessionId: id,
    });
    const tool = customTools.find(({ name }) => name === 'sandbox_command')!;
    const execute = (command: string) =>
      tool.execute('call', { command }, undefined, undefined, {} as never);

    const get =
      'curl -fsSG --data-urlencode "q=two words" https://example.test/api -w "%{http_code}" | head -n2';
    if (mode === 'approval') approveSandboxCommand.mockResolvedValueOnce({ approved: true });
    expect(await execute(get)).toMatchObject({
      content: [{ text: JSON.stringify({ exitCode: 0, output: 'response\n200' }) }],
    });
    expect(fetch).toHaveBeenLastCalledWith(
      new URL('https://example.test/api?q=two+words'),
      expect.objectContaining({ method: 'GET', credentials: 'omit' }),
      expect.any(Function),
    );
    expect(approveSandboxCommand).toHaveBeenCalledTimes(mode === 'approval' ? 1 : 0);

    const post = 'curl -X POST --data "name=one" https://example.test/api';
    expect(await execute(post)).toMatchObject({ isError: true });
    expect(fetch).toHaveBeenCalledTimes(1);
    if (mode === 'plan') {
      expect(
        await execute(`curl -o ${sharedPath(id)}/report.bin https://example.test/report`),
      ).toMatchObject({
        isError: true,
      });
      expect(approveSandboxCommand).not.toHaveBeenCalled();
      fetch.mockResolvedValueOnce(new Response('response\n'.repeat(16_000)));
      const large = await execute('curl -fsS https://example.test/api');
      const [response] = large.content;
      if (response?.type !== 'text') throw new Error('Expected a text command result');
      expect(JSON.parse(response.text)).toMatchObject({
        exitCode: 0,
        full_output_path: expect.stringContaining('command-output'),
      });
      return;
    }

    expect(approveSandboxCommand).toHaveBeenLastCalledWith(
      expect.objectContaining({
        grant: { keys: [expect.stringContaining('http-write')], label: expect.any(String) },
      }),
    );
    approveSandboxCommand.mockResolvedValueOnce({ approved: true });
    expect(await execute(post)).toMatchObject({
      content: [{ text: JSON.stringify({ exitCode: 0, output: 'response\n' }) }],
    });
    expect(fetch).toHaveBeenLastCalledWith(
      new URL('https://example.test/api'),
      expect.objectContaining({ method: 'POST', body: 'name=one', redirect: 'manual' }),
      expect.any(Function),
    );
  },
);

it
  .skipIf(
    !existsSync(
      join('.build', 'scopedfs', process.platform === 'win32' ? 'scopedfs.exe' : 'scopedfs'),
    ),
  )
  .each(['plan', 'approval', 'auto-approval'] as const)(
  '%s 解析相同的搜索和管道并按权限执行',
  async (mode) => {
    database();
    const host = hostPorts();
    const approveSandboxCommand = vi.fn().mockResolvedValue({ approved: false });
    provideTestHostPorts({
      ...host,
      desktop: { ...host.desktop, approve: approvalHandlers({ command: approveSandboxCommand }) },
    });
    const id = insertSession(null);
    writePermissionMode(id, mode);
    const share = chatShareDirectory(id);
    const privacy = chatSessionDirectory(id);
    writeFileSync(join(share, 'a.ts'), 'TODO\n');
    writeFileSync(join(share, 'b.md'), 'TODO\n');
    writeFileSync(join(share, 'manifest.json'), '{"name":"demo"}');
    const bytes = Buffer.from([0, 1, 255, 128]);
    writeFileSync(join(share, 'sample.bin'), bytes);
    const { customTools } = await agentEnvironment().sessionOptions(null, `${privatePath(id)}`, {
      sessionId: id,
    });
    const tool = customTools.find(({ name }) => name === 'sandbox_command')!;
    const run = (command: string) =>
      tool.execute('call', { command }, undefined, undefined, {} as never);
    const runWithPermission = (command: string) => {
      if (mode === 'approval') approveSandboxCommand.mockResolvedValueOnce({ approved: true });
      return run(command);
    };
    const output = (value: string) => ({
      content: [{ text: JSON.stringify({ exitCode: 0, output: value }) }],
    });
    const search = `rg -ni -g "*.ts" todo ${sharedPath(id)} | head -n 1`;
    if (mode === 'approval') await expect(run(search)).resolves.toMatchObject({ isError: true });
    await expect(runWithPermission(search)).resolves.toMatchObject(output('a.ts:1:TODO\n'));
    await expect(
      runWithPermission(`rg --files -g "*.ts" ${sharedPath(id)} | wc -l`),
    ).resolves.toMatchObject(output('1\n'));
    const manifest =
      process.platform === 'win32'
        ? `Get-Content -LiteralPath ${sharedPath(id)}/manifest.json`
        : `/bin/cat ${sharedPath(id)}/manifest.json`;
    await expect(runWithPermission(`${manifest} | jq -r .name`)).resolves.toMatchObject(
      output('demo\n'),
    );
    const copy = `cp ${sharedPath(id)}/sample.bin ${privatePath(id)}/copy.bin`;
    if (mode !== 'auto-approval') {
      await expect(run(copy)).resolves.toMatchObject({ isError: true });
      expect(existsSync(join(privacy, 'copy.bin'))).toBe(false);
    }
    if (mode !== 'plan') {
      await expect(runWithPermission(copy)).resolves.toMatchObject(output(''));
      expect(readFileSync(join(privacy, 'copy.bin'))).toEqual(bytes);
    }
    if (mode === 'auto-approval') {
      vi.spyOn(publicWeb, 'fetchPublicWebPage').mockImplementation(async () => new Response(bytes));
      await expect(
        run(
          `curl -fsSL -o ${sharedPath(id)}/result.bin https://example.test/file && wc -c ${sharedPath(id)}/result.bin`,
        ),
      ).resolves.toMatchObject(output('4\n'));
      expect(readFileSync(join(share, 'result.bin'))).toEqual(bytes);
    }
    expect(approveSandboxCommand).toHaveBeenCalledTimes(mode === 'approval' ? 6 : 0);
    await expect(run(`rg --pre cat TODO ${sharedPath(id)}`)).resolves.toMatchObject({
      isError: true,
    });
    await expect(
      run(`cat ${sharedPath(id)}/a.ts | tee ${privatePath(id)}/out.txt`),
    ).resolves.toMatchObject({
      isError: true,
    });
    await expect(run(`cp ${sharedPath(id)}/sample.bin ../copy.bin`)).resolves.toMatchObject({
      isError: true,
    });
    expect(existsSync(join(privacy, 'out.txt'))).toBe(false);
    expect(approveSandboxCommand).toHaveBeenCalledTimes(
      mode === 'plan' ? 0 : mode === 'approval' ? 9 : 3,
    );
  },
);

it('请求批准提供联网和连接器，拒绝和取消均不调用连接器', async () => {
  database();
  const host = hostPorts();
  const approveToolAction = vi
    .fn<ApprovalHandler<'tool'>>()
    .mockResolvedValueOnce({ approved: false, note: '改用草稿' })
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
  expect(prompt).toContain('approval, including read commands');
  expect(customTools.map((tool) => tool.name)).toEqual(
    expect.arrayContaining(['download_file', 'web_search', 'web_fetch', 'mail_send', 'delion']),
  );
  expect(customTools.map((tool) => tool.name)).not.toContain('bash');
  const send = customTools.find(({ name }) => name === 'mail_send')!;
  const payload = { address: 'person@example.test', body: 'Hello' };
  const execute = (signal?: AbortSignal) =>
    send.execute('1', payload, signal, undefined, {} as never);
  expect(await execute()).toMatchObject({
    isError: true,
    content: [{ text: 'The operation was not approved or was cancelled. User note: 改用草稿' }],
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
      .find(({ name }) => name === 'delion')!
      .execute('call', { command: 'query_todos' }, undefined, undefined, {} as never),
  ).resolves.toMatchObject({ isError: true });
  expect(approveToolAction.mock.lastCall?.[0].grant?.keys).toEqual(['delion:query_todos']);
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
    await expect(run('web_search', { query: 'Delion' })).resolves.toMatchObject({
      content: [{ text: expect.stringContaining('Search result') }],
    });
    await expect(run('web_fetch', { url: 'https://page.example/' })).resolves.toMatchObject({
      content: [{ text: expect.stringContaining('Test page') }],
    });
    expect(approve).toHaveBeenCalledTimes(mode === 'approval' ? 2 : 0);
  },
);

it.each(['auto-approval', 'plan'] as const)(
  '%s 直接联网搜索和调用已分类的读取工具',
  async (mode) => {
    database();
    const host = hostPorts();
    const approveToolAction = vi.fn().mockResolvedValue({ approved: false });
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
    await expect(run('web_search', { query: 'Delion Bot' })).resolves.toMatchObject({
      content: [{ text: expect.stringContaining('Result') }],
    });
    await expect(run('read_item', {})).resolves.toMatchObject({
      content: [{ text: 'read result' }],
    });
    expect(execute).toHaveBeenCalledExactlyOnceWith({}, undefined, true);
    expect(approveToolAction).not.toHaveBeenCalled();
    if (mode === 'auto-approval')
      await expect(run('update_item', {})).resolves.toMatchObject({ isError: true });
    else expect(customTools.some(({ name }) => name === 'update_item')).toBe(false);
    await expect(run('web_fetch', { url: 'http://127.0.0.1/' })).rejects.toThrow(
      'Network access not approved',
    );
    expect(approveToolAction).toHaveBeenCalledTimes(mode === 'auto-approval' ? 2 : 1);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
  },
);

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
    if (!key) return { approved: false };
    if (fields[0]?.value === competing) writeFileSync(competing, 'concurrent');
    grants.add(key);
    return { approved: true };
  });
  const approveSandboxCommand = vi.fn().mockResolvedValue({ approved: false });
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
    const command =
      process.platform === 'win32'
        ? `type ${sharedPath(id)}\\a.txt`
        : `cat ${sharedPath(id)}/a.txt`;
    await expect(run('sandbox_command', { command })).resolves.toMatchObject({
      content: [{ text: 'changed' }],
    });
    expect(approveSandboxCommand).not.toHaveBeenCalled();
    expect(approveToolAction).not.toHaveBeenCalled();
    await expect(
      run('sandbox_command', { command: `${command} > output.txt` }),
    ).resolves.toMatchObject({ isError: true });
    expect(approveSandboxCommand).toHaveBeenCalledOnce();
    await expect(run('delete', { path: `${sharedPath(id)}/a.txt` })).resolves.toMatchObject({
      isError: true,
    });
    expect(readFileSync(join(chatShareDirectory(id), 'a.txt'), 'utf8')).toBe('changed');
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
      .mockResolvedValue({ approved: false });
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
      await expect(
        run('sandbox_command', { command: `mkdir ${projectPath()}/reports` }),
      ).resolves.toMatchObject({
        isError: true,
      });
      expect(approveFileChange).toHaveBeenLastCalledWith(
        expect.objectContaining({
          kind: 'file',
          action: 'mkdir',
          path: 'user@remote: /srv/project/reports',
        }),
      );
    }
    expect(
      state.scopedFile.mock.calls.filter(([, request]) => request.action !== 'instructions'),
    ).toEqual([
      ['/srv/project', expect.objectContaining({ action: 'ls' }), expect.any(AbortSignal)],
    ]);
  },
);

describe('受限普通对话', () => {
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
            path: join(root, 'home', '.delion-bot', 'skills', 'global-skill', 'SKILL.md'),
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
        expect(options.scopedResources?.skillPrompt).toContain('Validate project files');
        expect(options.scopedResources?.skillPrompt).not.toContain('Read the test fixtures.');
        expect(options.scopedResources?.skillPrompt).toContain('Use the global workflow');
        expect(options.scopedResources?.skillPrompt).toContain(state.globalSkills[0]!.path);
        const call = (name: string, params: unknown) =>
          options.customTools
            .find((tool) => tool.name === name)!
            .execute('call', params, undefined, undefined, {} as never);
        await expect(call('read_skill', { name: 'test-skill' })).resolves.toMatchObject({
          content: [{ text: skill }],
        });
        await expect(call('read', { path: `${projectPath()}/pixel.png` })).resolves.toMatchObject({
          content: expect.arrayContaining([
            expect.objectContaining({ type: 'image', mimeType: 'image/png' }),
          ]),
        });
        const command = await call('sandbox_command', {
          command: `cat ${projectPath()}/build.log | head -n 29002`,
        });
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
        const partial = await call('sandbox_command', {
          command: `head -n 2 ${projectPath()}/build.log && cat ${projectPath()}/../escape`,
        });
        const partialText = partial.content[0]!;
        if (partialText.type !== 'text') throw new Error('Expected a text command result');
        expect(JSON.parse(partialText.text)).toMatchObject({
          error: expect.any(String),
          output: 'start\ndetail\n',
        });
      } finally {
        state.globalSkills = [];
        rmSync(source);
        rmSync(globalSource);
        rmSync(skillPath);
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
    const parentPlan = launchPlan(row(id));
    const childPlan = launchPlan(row(child));
    const parentRoots = scopedDirectories(row(id));
    expect(parentPlan).toMatchObject({ mode: 'auto-approval', hostCwd: chatSessionDirectory(id) });
    expect(childPlan).toMatchObject({ mode: 'auto-approval', hostCwd: chatSessionDirectory(id) });
    expect(parentRoots[1]?.host).toBe(realpathSync(share).replaceAll('\\', '/'));
    expect(scopedDirectories(row(child))).toEqual(parentRoots);
  });

  it('受限 Delion 命令不能通过资源引用读取宿主文件', async () => {
    database();
    const id = insertSession(null);
    writePermissionMode(id, 'plan');
    const { customTools } = await agentEnvironment().sessionOptions(null, `${privatePath(id)}`, {
      sessionId: id,
    });
    state.executeDomain.mockClear();
    const ref = { type: 'workspace', id: join(root, 'host-file.txt') };
    const result = await customTools
      .find(({ name }) => name === 'delion')!
      .execute(
        'call',
        { command: 'read_resource', input: { ref } },
        undefined,
        undefined,
        {} as never,
      );
    expect(result).toMatchObject({ isError: true });
    expect(state.executeDomain).not.toHaveBeenCalled();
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
        'sandbox_command',
        'session_read',
        'session_search',
        'delion',
        'web_search',
        'web_fetch',
      ]),
    );
    expect(
      names.some((name) => ['write', 'edit', 'mkdir', 'delete', 'download_file'].includes(name)),
    ).toBe(false);
    const delion = options.customTools.find(({ name }) => name === 'delion')!;
    await expect(
      delion.execute('call', { command: 'delete_todo' }, undefined, undefined, {} as never),
    ).resolves.toMatchObject({ isError: true });
    const prompt = modelPrompt(options);
    expect(prompt).toContain(`${privatePath(id)}`);
    expect(prompt).toContain(`${sharedPath(id)}`);
    expect(prompt).not.toContain(`${projectPath()}`);
    expect(prompt).toContain('Mode: plan');
    expect(prompt).toContain('Retry only after identifying a concrete correction');
    expect(prompt).not.toContain('Use download_file');
    expect(prompt).toContain(id);
    expect(prompt).not.toContain('DELION_COMMAND');
    expect(prompt).toContain(privatePath(id));
  });

  it('模型提示只推荐当前启用的命令和联网工具', async () => {
    database();
    state.disabledTools.mockReturnValue(new Set(['sandbox_command', 'web_search']));
    const id = insertSession(null);
    writePermissionMode(id, 'plan');
    const options = await agentEnvironment().sessionOptions(null, `${privatePath(id)}`, {
      sessionId: id,
    });
    const prompt = modelPrompt(options);
    expect(prompt).toContain('Prefer web_fetch for web queries');
    expect(prompt).not.toContain('web_search');
    expect(prompt).not.toContain('sandbox_command');
    expect(prompt).not.toContain('rg --files');
  });

  it('完全访问和项目默认权限共用命令入口和真实工作目录', async () => {
    database();
    const id = insertSession(null);
    writePermissionMode(id, 'full');
    const full = await agentEnvironment().sessionOptions(null, row(id).cwd!, {
      sessionId: id,
    });
    expect(launchPlan(row(id)).hostCwd).toBe(chatSessionDirectory(id));
    expect(modelPrompt(full)).toContain(`Working directory: ${privatePath(id)}`);
    expect(modelPrompt(full)).toContain(privatePath(id));
    const names = full.customTools.map(({ name }) => name);
    expect(names).toEqual(
      expect.arrayContaining(['sandbox_command', 'delion', 'web_search', 'web_fetch']),
    );
    expect(names).not.toContain('bash');
    db.prepare(
      `INSERT INTO workspace_entries (id, name, kind, local_path, updated_at) VALUES ('p1', '课题', 'project', ?, 'x')`,
    ).run(join(root, 'project'));
    mkdirSync(join(root, 'project'), { recursive: true });
    const projectId = insertSession('p1');
    expect(launchPlan(row(projectId)).mode).toBe('auto-approval');
    const writable = await agentEnvironment().sessionOptions('p1', `${projectPath()}`, {
      sessionId: projectId,
    });
    expect(writable.customTools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining(['read', 'write', 'edit', 'delete', 'web_search', 'sandbox_command']),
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
        .mockResolvedValueOnce({ approved: false })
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

  it.skipIf(
    !existsSync(
      join('.build', 'scopedfs', process.platform === 'win32' ? 'scopedfs.exe' : 'scopedfs'),
    ),
  )('命令获批后在隔离器中读取会话输入副本', async () => {
    database();
    const approveSandboxCommand = vi
      .fn()
      .mockResolvedValueOnce({ approved: false })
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
    const command = tools.find(({ name }) => name === 'sandbox_command')!;
    const params = {
      command: process.platform === 'win32' ? '@type inputs\\1' : 'exec /bin/cat inputs/1',
      files: [`${sharedPath(id)}/input.txt`],
    };
    const execute = () => command.execute('call', params, undefined, undefined, {} as never);
    expect(await execute()).toMatchObject({ isError: true });
    expect(await execute()).toMatchObject({
      content: [{ text: JSON.stringify({ exitCode: 0, output: 'approved input' }) }],
    });
    expect(approveSandboxCommand).toHaveBeenCalledTimes(2);
  });

  it('命令审批不允许列出受保护目录', async () => {
    database();
    const approveSandboxCommand = vi
      .fn()
      .mockResolvedValueOnce({ approved: false })
      .mockResolvedValueOnce({ approved: true })
      .mockResolvedValueOnce({ approved: false });
    const host = hostPorts();
    provideTestHostPorts({
      ...host,
      desktop: { ...host.desktop, approve: approvalHandlers({ command: approveSandboxCommand }) },
    });
    const id = insertSession(null);
    writePermissionMode(id, 'approval');
    const directory = host.paths.userData();
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, 'listed.txt'), '');
    const { customTools } = await agentEnvironment().sessionOptions(null, `${privatePath(id)}`, {
      sessionId: id,
    });
    const tool = customTools.find(({ name }) => name === 'sandbox_command')!;
    const command =
      process.platform === 'win32' ? `dir /b "${directory}"` : `/bin/ls "${directory}"`;
    const execute = () => tool.execute('call', { command }, undefined, undefined, {} as never);
    expect(await execute()).toMatchObject({ isError: true });
    const result = await execute();
    expect(result).toMatchObject({ isError: true });
    expect(JSON.stringify(result)).not.toContain('listed.txt');
    expect(await execute()).toMatchObject({ isError: true });
    expect(approveSandboxCommand).toHaveBeenCalledTimes(3);
  });

  it('获批复合命令不能写入会话目录', async () => {
    database();
    const approveSandboxCommand = vi.fn().mockResolvedValue({ approved: true });
    const host = hostPorts();
    provideTestHostPorts({
      ...host,
      desktop: { ...host.desktop, approve: approvalHandlers({ command: approveSandboxCommand }) },
    });
    const id = insertSession(null);
    const share = chatShareDirectory(id);
    const privacy = chatSessionDirectory(id);
    const input = '01_原文.txt';
    const output = '02_副本.txt';
    writeFileSync(join(share, input), 'shared content');
    const { customTools } = await agentEnvironment().sessionOptions(null, `${privatePath(id)}`, {
      sessionId: id,
    });
    const tool = customTools.find(({ name }) => name === 'sandbox_command')!;
    const copy =
      process.platform === 'win32'
        ? `copy ${sharedPath(id)}\\${input} ${privatePath(id)}\\${output} >nul`
        : `cp "${sharedPath(id)}/${input}" "${privatePath(id)}/${output}"`;
    const command = `${copy} && "${process.execPath}" -e "const fs=require('node:fs');process.stdout.write(fs.readFileSync('${privatePath(id)}/${output}','utf8')+' '+fs.realpathSync('${privatePath(id)}'))"`;
    const result = await tool.execute('call', { command }, undefined, undefined, {} as never);
    expect(result).toMatchObject({ isError: true });
    expect(approveSandboxCommand).toHaveBeenCalledWith(expect.objectContaining({ command }));
    expect(existsSync(join(privacy, output))).toBe(false);
    expect(readFileSync(join(share, input), 'utf8')).toBe('shared content');
  });

  it.skipIf(
    !existsSync(
      join('.build', 'scopedfs', process.platform === 'win32' ? 'scopedfs.exe' : 'scopedfs'),
    ),
  )('外部普通文件可只读访问，凭据和其他会话目录保持隔离', async () => {
    database();
    const directory = mkdtempSync(join(realpathSync('.build'), 'ambient-read-'));
    const file = join(directory, 'normal.txt');
    const credential = join(directory, '.env');
    const other = chatShareDirectory(insertSession(null));
    const otherFile = join(other, 'private.txt');
    try {
      writeFileSync(file, 'ordinary file');
      writeFileSync(credential, 'secret');
      writeFileSync(otherFile, 'private');
      const id = insertSession(null);
      const { customTools } = await agentEnvironment().sessionOptions(null, `${privatePath(id)}`, {
        sessionId: id,
      });
      const run = (name: string, path: string) =>
        customTools
          .find((tool) => tool.name === name)!
          .execute('call', { path }, undefined, undefined, {} as never);
      expect(await run('read', file)).toMatchObject({ content: [{ text: 'ordinary file' }] });
      expect(await run('ls', directory)).toMatchObject({
        content: [{ text: JSON.stringify({ entries: ['normal.txt'], limited: false }) }],
      });
      expect(await run('read', credential)).toMatchObject({ isError: true });
      expect(await run('read', otherFile)).toMatchObject({ isError: true });
      expect(await run('write', file)).toMatchObject({ isError: true });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.skipIf(
    !existsSync(
      join('.build', 'scopedfs', process.platform === 'win32' ? 'scopedfs.exe' : 'scopedfs'),
    ),
  )('每次单独批准写入，共享目录和私有目录分开', async () => {
    const approve = vi
      .fn()
      .mockResolvedValueOnce({ approved: true })
      .mockResolvedValueOnce({ approved: false })
      .mockResolvedValueOnce({ approved: true })
      .mockResolvedValueOnce({ approved: false })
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
    expect(existsSync(join(share, 'deliverable.txt'))).toBe(false);
    expect(approve).toHaveBeenCalledTimes(5);
  });

  it.skipIf(
    !existsSync(
      join('.build', 'scopedfs', process.platform === 'win32' ? 'scopedfs.exe' : 'scopedfs'),
    ),
  )('默认权限可直接写入本地项目，无法访问普通聊天目录', async () => {
    const approve = vi.fn().mockResolvedValue({ approved: false });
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
    const secret = join(root, 'user', 'delion.db');
    writeFileSync(secret, 'secret');
    const link = join(chatShareDirectory(id), 'outside');
    symlinkSync(join(root, 'user'), link, process.platform === 'win32' ? 'junction' : 'dir');
    const note = join(root, 'home', 'note.txt');
    writeFileSync(note, 'ext');
    expect(() => referenceFilePath(id, secret)).toThrow(
      'The path is outside the current workspace.',
    );
    expect(() => referenceFilePath(id, `${sharedPath(id)}/outside/delion.db`)).toThrow(
      'The link is outside the current workspace.',
    );
    expect(() => referenceFilePath(id, `${privatePath(id)}/../../etc/passwd`)).toThrow();
    expect(() => referenceFilePath(id, note)).toThrow('The path is outside the current workspace.');
    const shared = join(chatShareDirectory(id), 'shared.txt');
    writeFileSync(shared, 'shared');
    expect(referenceFilePath(id, `${sharedPath(id)}/shared.txt`)).toBe(realpathSync(shared));
  });
});
