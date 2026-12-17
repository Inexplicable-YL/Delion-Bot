import { beforeAll, describe, expect, it } from 'vitest';
import type { SessionManager as Manager } from '@earendil-works/pi-coding-agent';
import { loadPi } from '../../../../src/core/agent/pi';
import { preloadPi } from '../../../../src/core/agent/session/store';
import {
  removeOrphanToolResults,
  repairDanglingToolResults,
} from '../../../../src/core/agent/session/repair';
import '../../host-mock';

let SessionManager: typeof Manager;

beforeAll(async () => {
  await preloadPi();
  ({ SessionManager } = await loadPi());
});

const call = (id: string, name = 'bash') =>
  ({
    type: 'toolCall',
    id,
    name,
    arguments: { command: 'ls' },
  }) as const;

const assistantWith = (
  calls: readonly ReturnType<typeof call>[],
  stopReason: 'toolUse' | 'error' | 'aborted' = 'toolUse',
) =>
  ({
    role: 'assistant',
    content: calls,
    api: 'openai-completions',
    provider: 'p',
    model: 'm',
    usage: {},
    stopReason,
    timestamp: 2,
  }) as never;

const lastEntry = (manager: Manager) => manager.getBranch().at(-1)!;

describe('repair of interrupted tool calls', () => {
  it('answers a tool call that never recorded a result and says the outcome is unknown', () => {
    const manager = SessionManager.inMemory();
    manager.appendMessage({ role: 'user', content: 'run it', timestamp: 1 });
    manager.appendMessage(assistantWith([call('call-1')]));

    repairDanglingToolResults(manager);

    const entry = lastEntry(manager);
    expect(entry.type).toBe('message');
    if (entry.type !== 'message' || entry.message.role !== 'toolResult')
      throw new Error('expected a tool result');
    expect(entry.message.toolCallId).toBe('call-1');
    expect(entry.message.isError).toBe(true);
    expect(entry.message.content[0]).toMatchObject({
      text: expect.stringContaining('outcome is unknown'),
    });
  });

  it('is idempotent and only answers the calls that are still open', () => {
    const manager = SessionManager.inMemory();
    manager.appendMessage({ role: 'user', content: 'run both', timestamp: 1 });
    manager.appendMessage(assistantWith([call('call-1'), call('call-2')]));
    manager.appendMessage({
      role: 'toolResult',
      toolCallId: 'call-1',
      toolName: 'bash',
      content: [{ type: 'text', text: 'done' }],
      isError: false,
      timestamp: 3,
    });

    repairDanglingToolResults(manager);
    const repaired = manager.getBranch().length;
    repairDanglingToolResults(manager);

    expect(manager.getBranch().length).toBe(repaired);
    const results = manager
      .getBranch()
      .flatMap((entry) =>
        entry.type === 'message' && entry.message.role === 'toolResult'
          ? [entry.message.toolCallId]
          : [],
      );
    expect(results).toEqual(['call-1', 'call-2']);
  });

  it('leaves a conversation without tool calls untouched', () => {
    const manager = SessionManager.inMemory();
    manager.appendMessage({ role: 'user', content: 'hi', timestamp: 1 });
    const before = manager.getBranch().length;
    repairDanglingToolResults(manager);
    expect(manager.getBranch().length).toBe(before);
  });

  it('does not append a result once a later message already followed the call', () => {
    const manager = SessionManager.inMemory();
    manager.appendMessage({ role: 'user', content: 'run it', timestamp: 1 });
    manager.appendMessage(assistantWith([call('call-1')]));
    manager.appendMessage({ role: 'user', content: 'never mind', timestamp: 3 });
    const before = manager.getBranch().length;
    repairDanglingToolResults(manager);
    expect(manager.getBranch().length).toBe(before);
  });

  it.each(['error', 'aborted'] as const)(
    'does not answer calls of an interrupted %s assistant message',
    (stopReason) => {
      const manager = SessionManager.inMemory();
      manager.appendMessage({ role: 'user', content: 'run it', timestamp: 1 });
      manager.appendMessage(assistantWith([call('call-1')], stopReason));
      const before = manager.getBranch().length;

      repairDanglingToolResults(manager);

      expect(manager.getBranch().length).toBe(before);
    },
  );

  it('removes tool results whose assistant call is not replayed', () => {
    const live = assistantWith([call('live')]);
    const aborted = assistantWith([call('aborted')], 'aborted');
    const result = (toolCallId: string) => ({
      role: 'toolResult' as const,
      toolCallId,
      toolName: 'bash',
      content: [{ type: 'text' as const, text: 'done' }],
      isError: false,
      timestamp: 3,
    });
    const messages = [live, result('live'), aborted, result('aborted')] as never[];

    expect(removeOrphanToolResults(messages)).toEqual([live, result('live'), aborted]);
  });
});

it('accepts each parallel result once within its batch and rejects stale or mislabelled results', () => {
  const first = assistantWith([call('a'), call('b'), call('lost')]);
  const next = assistantWith([call('a')]);
  const result = (toolCallId: string, toolName = 'bash') => ({
    role: 'toolResult' as const,
    toolCallId,
    toolName,
    content: [{ type: 'text' as const, text: toolCallId }],
    isError: false,
    timestamp: 3,
  });
  const a = result('a');
  const b = result('b');
  const later = { ...a, timestamp: 4 };
  const user = { role: 'user' as const, content: 'continue', timestamp: 5 };
  const replay = removeOrphanToolResults([
    first,
    result('a', 'other'),
    b,
    a,
    b,
    next,
    result('lost'),
    later,
    user,
    later,
  ]);
  expect(replay).toEqual([first, b, a, next, later, user]);
});
