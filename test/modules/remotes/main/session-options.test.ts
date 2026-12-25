import { rmSync } from 'node:fs';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';

const state = vi.hoisted(() => ({
  remote: true,
  disabled: new Set<string>(['web_fetch']),
}));

vi.mock('electron', () => ({ app: { getPath: () => 'C:\\data' } }));
vi.mock('../../../../src/core/remote/helper', () => ({
  helperSession: () => ({ scopedFile: async () => ({ entries: [] }) }),
}));
vi.mock('../../../../src/core/remote/context', () => ({
  syncRemoteContext: async () => ({
    skillPaths: [
      'C:\\data\\remote-context\\r1\\p-remote\\repo\\.agents\\skills',
      'C:\\data\\remote-context\\r1\\p-remote\\home\\.nisyro\\skills',
    ],
    agentsFiles: [{ path: '/root/proj/AGENTS.md', content: '暗号：菠萝' }],
  }),
}));
vi.mock('../../../../src/core/capabilities/command-dispatch', () => ({}));
vi.mock('../../../../src/core/capabilities/skills', () => ({
  builtinSkillsDirectory: () => 'C:\\skills',
  ensureBuiltinSkills: () => {},
  effectiveDisabledSkills: () => new Set<string>(),
  globalSkillDirectories: () => ['C:\\skills'],
  listGlobalSkills: () => [],
  readDisabledSkillPaths: () => new Set<string>(),
}));
vi.mock('../../../../src/core/capabilities/mcp', () => ({
  mcpToolDefinitions: () => [],
  mcpCatalogRevision: () => 0,
  mcpCatalogSignal: () => new AbortController().signal,
  executeMcpTool: vi.fn(),
}));
vi.mock('../../../../src/core/capabilities/tools', () => ({
  readDisabledTools: () => state.disabled,
}));

import { agentEnvironment } from '../../../../src/core/agent/environment';
import { provideTestHostPorts } from '../../../core/host-mock';
import { tempRoot } from '../../../core/host';

const localProject = tempRoot('nisyro-session-options-');
afterAll(() => rmSync(localProject, { recursive: true, force: true }));

provideTestHostPorts({
  paths: { bash: () => 'C:\\Git\\bash.exe' },
  database: () =>
    ({
      prepare: (sql: string) => ({
        get: (id: string) =>
          sql.includes('FROM sessions')
            ? { id, parent_id: null, project_id: id === 'remote-chat' ? 'p-remote' : 'p-local' }
            : id?.startsWith('session-permission:')
              ? { value: 'full-confirmed' }
              : undefined,
        all: () => [],
      }),
    }) as never,
  projects: {
    find: () => ({ name: '课题', path: localProject }),
    local: () => [],
    remoteOf: (id) =>
      state.remote && id === 'p-remote'
        ? {
            id,
            path: '/root/proj',
            remoteId: 'r1',
            label: 'gpu',
            target: { host: 'root@10.0.0.5', keyPath: null },
          }
        : null,
  },
});

const names = (tools: ToolDefinition[]) => tools.map((tool) => tool.name).sort();

beforeEach(() => {
  state.remote = true;
  state.disabled = new Set(['web_fetch']);
});

describe('远程会话环境', () => {
  it('远程完全访问使用统一命令和项目真实路径', async () => {
    const options = await agentEnvironment().sessionOptions('p-remote', '/root/proj', {
      sessionId: 'remote-chat',
    });
    expect(names(options.customTools)).toEqual(
      [
        'delete',
        'nisyro',
        'download_file',
        'edit',
        'find',
        'grep',
        'ls',
        'mkdir',
        'read',
        'read_skill',
        'recall_output',
        'run_code',
        'save_run_code_script',
        'command',
        'session_read',
        'session_search',
        'web_fetch',
        'web_search',
        'write',
      ].sort(),
    );
    const prompt = options.permissions!.prompt('full', new Set(names(options.customTools)));
    expect(prompt).toContain('Working directory: /root/proj');
    expect(prompt).toContain('/root/proj');
  });

  it('远程完全访问沿用用户的联网能力开关', async () => {
    const options = await agentEnvironment().sessionOptions('p-remote', '/root/proj', {
      sessionId: 'remote-chat',
    });
    expect([...options.disabledTools]).toEqual(['web_fetch']);
  });

  it('远端 AGENTS.md 的内容与远端路径一起注入，本地全局上下文不丢', async () => {
    const options = await agentEnvironment().sessionOptions('p-remote', '/root/proj', {
      sessionId: 'remote-chat',
    });
    const prompt = options.permissions!.prompt('full', new Set(names(options.customTools)));
    expect(prompt).toContain('<project_instructions path="/root/proj/AGENTS.md">');
    expect(prompt).toContain('暗号：菠萝');
  });
});

describe('本地会话环境', () => {
  it('本地完全访问在真实项目目录中使用文件工具和 Nisyro 命令', async () => {
    state.remote = false;
    const options = await agentEnvironment().sessionOptions('p-local', localProject, {
      sessionId: 'local-chat',
    });
    expect(names(options.customTools)).toEqual(
      expect.arrayContaining(['nisyro', 'command', 'read', 'write', 'web_fetch', 'web_search']),
    );
    const prompt = options.permissions!.prompt('full', new Set(names(options.customTools)));
    expect(prompt).toContain(`Working directory: ${localProject.replaceAll('\\', '/')}`);
    expect(prompt).toContain(localProject.replaceAll('\\', '/'));
  });
});
