import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve as resolveLocal } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai';

const state = vi.hoisted(() => ({ root: '' }));
vi.mock('electron', () => ({ app: { getPath: () => state.root, isPackaged: false } }));

import { loadPi, openPiSession } from '../../../../src/core/agent/pi';
import { sandboxCommandTool } from '../../../../src/core/agent/sandbox/local-command';
import { scopedFileTools } from '../../../../src/core/agent/sandbox/scoped-files';
import { row } from '../../../../src/core/agent/session/store';
import type { StoredLlmProvider } from '../../../../src/core/agent/model/llm-config';
import { provideTestHostPorts } from '../../../core/host-mock';

const remotePath = '/root/proj';
const target = { host: 'root@127.0.0.1', keyPath: null };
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
  provideTestHostPorts({
    paths: { userData: () => state.root },
    database: () =>
      ({
        prepare: (sql: string) => ({
          get: (id: string) =>
            sql.includes('FROM sessions')
              ? { id, project_id: 'remote' }
              : { value: 'full-confirmed' },
        }),
      }) as never,
    projects: {
      local: () => [],
      find: () => null,
      remoteOf: (id) => ({ id, path: remotePath, remoteId: 'remote', label: 'remote', target }),
    },
  });
});
afterEach(() => rmSync(state.root, { force: true, recursive: true }));

describe('远程会话接线', () => {
  const contentOf = (message: object) =>
    'content' in message ? (message as { content?: unknown }).content : undefined;

  it('使用真实 cwd 和远端工具创建 Pi 会话', async () => {
    const meta = row('session');
    const { tools: files } = scopedFileTools(meta, await loadPi(), 'full');
    const session = await openPiSession({
      cwd: '/srv/proj',
      selection: { provider, model: 'test-model', effort: null },
      appendSystemPrompt: [],
      restricted: true,
      customTools: [...files, sandboxCommandTool(meta)!],
      shellPath: 'C:\\Program Files\\Git\\bin\\bash.exe',
      skillPaths: [],
      globalSkillDirs: [],
      disabledSkills: new Set(),
      disabledTools: [],
    });
    const tools = session.getAllTools();
    for (const name of ['read', 'write', 'edit', 'command', 'ls', 'find', 'grep']) {
      expect(tools.find((tool) => tool.name === name)?.sourceInfo.source, name).toBe('sdk');
    }
    expect(session.getActiveToolNames()).toEqual(
      expect.arrayContaining(['read', 'write', 'edit', 'command', 'ls', 'find', 'grep']),
    );
    expect(existsSync(resolveLocal(remotePath))).toBe(false);
    session.dispose();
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
      const last = context.at(-1)!;
      expect(last.role).toBe('custom');
      const injected = typeof contentOf(last) === 'string' ? contentOf(last) : '';
      expect(injected).toContain('recovered_workspace');
      expect(injected).toContain('restored workspace');
      expect(injected).toContain('context_budget');
      expect(context.some((message) => message.role === 'user')).toBe(true);
      expect(context.some((message) => message.role === 'system')).toBe(false);
      expect(recoverContext).toHaveBeenCalledTimes(1);
      expect(
        manager
          .getBranch()
          .filter(
            (entry) => entry.type === 'custom_message' && entry.customType === 'delion-context',
          ),
      ).toHaveLength(1);
      const repeated = await session.agent.transformContext!(
        session.sessionManager.buildSessionContext().messages,
      );
      expect(repeated).toHaveLength(context.length);
    } finally {
      session.dispose();
    }
  }, 60_000);

  it('上下文溢出时裁剪较早内容恢复，不再发起可能再次溢出的摘要请求', async () => {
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
    });
    try {
      let turn = 0;
      const checkpoint = 'API verified. The next step is to integrate the UI.';
      session.agent.streamFunction = (model) => {
        const stream = createAssistantMessageEventStream();
        const overflow = ++turn === 3;
        const response: AssistantMessage = {
          role: 'assistant',
          api: model.api,
          provider: model.provider,
          model: model.id,
          timestamp: Date.now(),
          stopReason: overflow ? 'error' : 'stop',
          ...(overflow && { errorMessage: 'Your input exceeds the context window of this model' }),
          content: overflow
            ? []
            : [
                {
                  type: 'text',
                  text: checkpoint,
                },
              ],
          usage: {
            input: 10,
            output: 10,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 20,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
        };
        stream.end(response);
        return stream;
      };
      await session.prompt('Check the API. '.repeat(7_000));
      await session.prompt('Review the integration plan. '.repeat(4_000));
      await session.prompt('Continue the task.');

      expect(turn).toBe(4);
      expect(
        session.sessionManager.getBranch().findLast(({ type }) => type === 'compaction'),
      ).toMatchObject({
        details: {
          trim: { reply: checkpoint, request: expect.stringContaining('Check the API.') },
        },
      });
      expect(JSON.stringify(session.messages.map((message) => contentOf(message)))).toContain(
        'Continue the task.',
      );
    } finally {
      session.dispose();
    }
  }, 60_000);

  it('动态上下文作为持久隐藏消息追加，后续工具步骤和下一轮都不改写已有前缀', async () => {
    let background = 'Use concise answers.';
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
      personalContext: () => background,
    });
    try {
      const user = (turnId: string, text: string, timestamp: number) => ({
        role: 'user',
        content: `<delion-meta>${JSON.stringify({ turnId, body: text })}</delion-meta>\n${text}`,
        timestamp,
      });
      const firstRequest = [user('turn-1', 'Inspect the file', 1_000)] as never as Parameters<
        NonNullable<typeof session.agent.transformContext>
      >[0];
      const first = await session.agent.transformContext!(firstRequest);
      expect(first).toHaveLength(2);
      expect(first[0]!.role).toBe('user');
      expect(contentOf(first[0]!)).toBe('Inspect the file');
      expect(first[1]).toMatchObject({ role: 'custom', customType: 'delion-context' });
      expect(JSON.stringify(contentOf(first[1]!))).toContain('<delion-context>');
      expect(JSON.stringify(contentOf(first[1]!))).toContain('context_budget');
      expect(JSON.stringify(contentOf(first[1]!))).toContain('Use concise answers.');
      expect(JSON.stringify(first.at(-1))).not.toContain('"role":"system"');

      const secondRequest = [
        ...first,
        {
          role: 'assistant',
          content: [{ type: 'toolCall', id: 'call-1', name: 'read', arguments: {} }],
          timestamp: 1_001,
        },
        {
          role: 'toolResult',
          toolCallId: 'call-1',
          toolName: 'read',
          content: [{ type: 'text', text: 'output' }],
          isError: false,
          timestamp: 1_002,
        },
      ] as never as typeof firstRequest;
      const second = await session.agent.transformContext!(secondRequest);
      expect(second).toEqual(secondRequest);
      expect(second.some((message) => message.role === 'system')).toBe(false);

      background = 'Prefer concrete examples.';
      const nextTurn = [
        ...second,
        user('turn-2', 'Continue', 2_000),
      ] as never as typeof firstRequest;
      const third = await session.agent.transformContext!(nextTurn);
      expect(third).toHaveLength(nextTurn.length + 1);
      expect(third.slice(0, second.length)).toEqual(second);
      expect(contentOf(third[second.length]!)).toBe('Continue');
      expect(JSON.stringify(contentOf(third.at(-1)!))).toContain('Prefer concrete examples.');
      expect(JSON.stringify(contentOf(third[1]!))).toContain('Use concise answers.');
      expect(third.some((message) => message.role === 'system')).toBe(false);

      const afterTools = [
        ...third,
        {
          role: 'assistant',
          content: [{ type: 'toolCall', id: 'call-2', name: 'read', arguments: {} }],
          timestamp: 2_001,
        },
        {
          role: 'toolResult',
          toolCallId: 'call-2',
          toolName: 'read',
          content: [{ type: 'text', text: 'more output' }],
          isError: false,
          timestamp: 2_002,
        },
      ] as never as typeof firstRequest;
      expect(await session.agent.transformContext!(afterTools)).toEqual(afterTools);
      expect(
        session.sessionManager
          .getBranch()
          .filter(
            (entry) => entry.type === 'custom_message' && entry.customType === 'delion-context',
          ),
      ).toHaveLength(2);
    } finally {
      session.dispose();
    }
  }, 60_000);

  it('压缩摘要后没有开场用户消息时仍追加当前动态上下文', async () => {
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
      personalContext: () => 'Remember the design constraints.',
    });
    try {
      const splitTurn = [
        {
          role: 'compactionSummary',
          summary: 'Earlier work covered the parser.',
          tokensBefore: 5000,
          timestamp: 1_000,
        },
        {
          role: 'assistant',
          content: [{ type: 'toolCall', id: 'call-1', name: 'read', arguments: {} }],
          timestamp: 1_001,
        },
        {
          role: 'toolResult',
          toolCallId: 'call-1',
          toolName: 'read',
          content: [{ type: 'text', text: 'output' }],
          isError: false,
          timestamp: 1_002,
        },
      ] as never as Parameters<NonNullable<typeof session.agent.transformContext>>[0];
      const context = await session.agent.transformContext!(splitTurn);
      expect(context).toHaveLength(splitTurn.length + 1);
      const injected = context.at(-1)!;
      expect(injected).toMatchObject({ role: 'custom', customType: 'delion-context' });
      expect(JSON.stringify(contentOf(injected))).toContain('Remember the design constraints.');
      expect(JSON.stringify(contentOf(injected))).toContain('context_budget');
    } finally {
      session.dispose();
    }
  }, 60_000);
});
