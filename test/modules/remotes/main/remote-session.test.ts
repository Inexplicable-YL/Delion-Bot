import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve as resolveLocal } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ root: '' }));
vi.mock('electron', () => ({ app: { getPath: () => state.root, isPackaged: false } }));

import { openPiSession } from '../../../../src/core/agent/pi';
import { remoteTools } from '../../../../src/core/agent/remote-tools';
import type { StoredLlmProvider } from '../../../../src/core/agent/llm-config';
import { provideTestHostPorts } from '../../../core/host-mock';

const remotePath = '/root/proj';
const provider: StoredLlmProvider = {
  id: '11111111-1111-4111-8111-111111111111',
  name: '测试',
  baseUrl: 'https://example.invalid/v1',
  apiKey: 'test',
  models: ['test-model'],
  piProvider: null,
  enabled: true,
};

beforeEach(() => {
  state.root = mkdtempSync(join(tmpdir(), 'delion-remote-session-'));
  provideTestHostPorts({ paths: { userData: () => state.root } });
});
afterEach(() => rmSync(state.root, { force: true, recursive: true }));

describe('远程会话接线', () => {
  it('cwd 用远端路径建会话，七个工具是 Delion Bot 的远程版本且不在本地建目录', async () => {
    const session = await openPiSession({
      cwd: remotePath,
      selection: { provider, model: 'test-model', effort: null },
      appendSystemPrompt: ['远端项目 /root/proj'],
      customTools: await remoteTools(remotePath, { host: 'root@127.0.0.1', keyPath: null }),
      shellPath: 'C:\\Program Files\\Git\\bin\\bash.exe',
      skillPaths: [],
      globalSkillDirs: [],
      disabledSkills: new Set(),
      disabledTools: [],
    });
    const tools = session.getAllTools();
    for (const name of ['read', 'write', 'edit', 'bash', 'ls', 'find', 'grep']) {
      expect(tools.find((tool) => tool.name === name)?.sourceInfo.source, name).toBe('sdk');
    }
    expect(session.getActiveToolNames()).toEqual(
      expect.arrayContaining(['read', 'write', 'edit', 'bash', 'ls', 'find', 'grep']),
    );
    expect(existsSync(resolveLocal(remotePath))).toBe(false);
    await session.dispose();
  }, 60_000);

  it('裁剪保留原始历史，下一次模型请求包含恢复的工作状态', async () => {
    const recoverContext = vi.fn(async () => ({ recovered_workspace: 'restored workspace' }));
    const session = await openPiSession({
      cwd: state.root,
      selection: { provider, model: 'test-model', effort: null },
      appendSystemPrompt: [],
      customTools: [],
      shellPath: '',
      skillPaths: [],
      globalSkillDirs: [],
      disabledSkills: new Set(),
      disabledTools: [],
      recoverContext,
    });
    try {
      const manager = session.sessionManager;
      const append = (content: string) =>
        manager.appendMessage({ role: 'user', content, timestamp: Date.now() });
      const old = append('old text '.repeat(10_000));
      append('recent text '.repeat(10_000));
      const latest = append('latest request');
      const result = await session.compact('--trim');
      expect(result.firstKeptEntryId).not.toBe(old);
      expect(manager.getBranch().some(({ id }) => id === old)).toBe(true);
      expect(manager.getBranch().some(({ id }) => id === latest)).toBe(true);
      const messages = manager.buildSessionContext().messages;
      const context = await session.agent.transformContext!(messages);
      expect(context.at(-1)).toMatchObject({
        role: 'system',
        sections: { recovered_workspace: 'restored workspace', context_budget: expect.any(String) },
      });
      expect(recoverContext).toHaveBeenCalledTimes(1);
    } finally {
      session.dispose();
    }
  }, 60_000);
});
