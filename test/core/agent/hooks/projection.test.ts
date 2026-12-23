import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  activeNotices,
  readNotices,
  storeNotice,
  withNotices,
} from '../../../../src/core/agent/hooks/display';
import {
  hookModelHistory,
  saveResultProjection,
} from '../../../../src/core/agent/hooks/result-projection';

it('reopens the original result, the model projection and the user notice independently', async () => {
  const { SessionManager } = await import('@earendil-works/pi-coding-agent');
  const directory = await mkdtemp(join(tmpdir(), 'hook-projection-'));
  try {
    const manager = SessionManager.create(directory, directory);
    manager.appendMessage({ role: 'user', content: 'start', timestamp: 1 });
    manager.appendMessage({
      role: 'assistant',
      content: [{ type: 'toolCall', name: 'read', id: 'a', arguments: { path: 'a' } }],
      api: 'openai-completions',
      provider: 'nisyro',
      model: 'm',
      stopReason: 'toolUse',
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      timestamp: 2,
    });
    const notice = {
      id: 'n1',
      event: 'PostToolUse' as const,
      sessionId: 's',
      at: 3,
      name: 'check',
      text: 'private',
    };
    storeNotice(manager, notice);
    storeNotice(manager, notice);
    saveResultProjection(manager, {
      id: 'a',
      name: 'read',
      result: [{ type: 'text', text: 'redacted' }],
      context: 'check',
    });
    const result = {
      role: 'toolResult' as const,
      toolCallId: 'a',
      toolName: 'read',
      content: [{ type: 'text' as const, text: 'original' }],
      details: { path: 'a' },
      timestamp: 4,
      isError: false,
    };
    manager.appendMessage(result);
    const second = manager.appendMessage({ ...result, timestamp: 5 });
    const open = SessionManager.open(manager.getSessionFile()!);
    const branch = open.getBranch();
    const canonical = open.buildSessionContext().messages;
    const projected = hookModelHistory(canonical, branch);
    expect(canonical.slice(2)).toEqual([result, { ...result, timestamp: 5 }]);
    expect(projected[2]).toEqual({
      ...result,
      details: undefined,
      content: [
        { type: 'text', text: 'redacted' },
        { type: 'text', text: 'check' },
      ],
    });
    expect(projected[3]).toBe(canonical[3]);
    expect(withNotices([], activeNotices(branch, 's'))).toMatchObject([{ content: 'private' }]);
    expect(readNotices(branch, 'other')).toEqual([]);
    open.appendCompaction('summary', second, 100);
    expect(activeNotices(open.getBranch(), 's')).toEqual([]);
    expect(readNotices(open.getBranch(), 's')).toEqual([notice]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
