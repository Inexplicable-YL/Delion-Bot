import { activityCheckpoint } from '../../../../src/core/agent/context/checkpoint';
import { recallOutput } from '../../../../src/core/agent/context/result-history';
import { beforeAll, describe, expect, it } from 'vitest';
import type { SessionManager as Manager } from '@earendil-works/pi-coding-agent';
import { loadPi } from '../../../../src/core/agent/pi';
import { preloadPi } from '../../../../src/core/agent/session/store';
import {
  replayToolHistory,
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

    expect(replayToolHistory(messages)).toEqual([live, result('live'), aborted]);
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
  const replay = replayToolHistory([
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
  expect(replay).toEqual([
    first,
    b,
    a,
    expect.objectContaining({
      toolCallId: 'lost',
      isError: true,
      details: { outcomeUnknown: true },
    }),
    next,
    later,
    user,
  ]);
});

it('retains the first matching result and does not duplicate a missing call when reopening a parallel batch', () => {
  const manager = SessionManager.inMemory();
  manager.appendMessage(
    assistantWith([call('done', 'command'), call('lost', 'command'), call('lost', 'command')]),
  );
  const recorded = {
    role: 'toolResult' as const,
    toolCallId: 'done',
    toolName: 'command',
    timestamp: 3,
    isError: false,
    content: [{ type: 'text' as const, text: 'done' }],
  };
  manager.appendMessage(recorded);
  manager.appendMessage({ ...recorded, toolName: 'other' });
  repairDanglingToolResults(manager);
  repairDanglingToolResults(manager);
  const results = manager
    .getBranch()
    .flatMap((item) =>
      item.type === 'message' && item.message.role === 'toolResult' ? [item.message] : [],
    );
  expect(results).toHaveLength(3);
  expect(results.at(-1)).toMatchObject({
    toolCallId: 'lost',
    isError: true,
    details: { outcomeUnknown: true },
  });
  expect(recallOutput(manager.getBranch(), {}).items).toHaveLength(1);
});

it('retains uncertainty for interrupted writes instead of inferring a file change or confirmed failure', () => {
  const manager = SessionManager.inMemory();
  manager.appendMessage(
    assistantWith([
      {
        ...call('write-file', 'write'),
        arguments: { command: 'ls', path: 'report.txt' },
      } as ReturnType<typeof call>,
    ]),
  );
  repairDanglingToolResults(manager);
  const history = manager.buildSessionContext().messages;
  const checkpoint = activityCheckpoint(history);
  expect(checkpoint.changes.size).toBe(0);
  expect(checkpoint.text).toContain('report.txt');
  expect(checkpoint.text).toContain('outcome unknown');
});

it('does not attach a stale repair to a new branch summary', () => {
  const manager = SessionManager.inMemory();
  manager.appendMessage({ role: 'user', content: 'begin', timestamp: 1 });
  manager.appendMessage(assistantWith([call('before')]));
  const previous = manager.getLeafId()!;
  manager.branchWithSummary(previous, 'switched');
  const count = manager.getBranch().length;
  repairDanglingToolResults(manager);
  expect(manager.getBranch()).toHaveLength(count);
});

it('settles interrupted history before later instructions on a request copy and preserves recorded result order', () => {
  const assistant = assistantWith([call('a'), call('b'), call('c')]);
  const user = { role: 'user' as const, content: 'continue', timestamp: 8 };
  const notice = {
    role: 'custom' as const,
    customType: 'notification',
    content: 'task finished',
    display: false,
    details: undefined,
    timestamp: 4,
  };
  const result = (id: string) => ({
    role: 'toolResult' as const,
    toolCallId: id,
    toolName: 'bash',
    content: [{ type: 'text' as const, text: id }],
    timestamp: 5,
    isError: false,
  });
  const history = [assistant, result('b'), notice, result('a'), user, result('c')];
  const original = structuredClone(history);
  const replay = replayToolHistory(history);
  expect(replay).toEqual([
    assistant,
    result('b'),
    result('a'),
    expect.objectContaining({ toolCallId: 'c', isError: true }),
    notice,
    user,
  ]);
  expect(replayToolHistory(replay)).toEqual(replay);
  expect(history).toEqual(original);
});

it('keeps call ids unique per assistant while allowing reuse in later tool rounds', () => {
  const first = assistantWith([call('same'), call('same'), call('same', 'other')]);
  const next = assistantWith([call('same', 'other')]);
  const replay = replayToolHistory([first, next]);
  expect(replay).toMatchObject([
    { content: [call('same')] },
    { toolCallId: 'same', toolName: 'bash' },
    { content: [call('same', 'other')] },
    { toolCallId: 'same', toolName: 'other' },
  ]);
});

it('carries unrecorded changes through local compaction before repair and isolates later batches reusing the same ids', () => {
  const write = (path: string) =>
    assistantWith([
      { ...call('same', 'write'), arguments: { command: 'ls', path } } as ReturnType<typeof call>,
    ]);
  const result = {
    role: 'toolResult' as const,
    toolName: 'write',
    toolCallId: 'same',
    content: [],
    isError: false,
    timestamp: 3,
  };
  const history = [
    write('unknown.txt'),
    write('saved.txt'),
    result,
    assistantWith([call('last', 'command')]),
  ];
  const pending = activityCheckpoint(history);
  const repaired = activityCheckpoint(replayToolHistory(history));
  expect(pending).toEqual(repaired);
  expect([...pending.changes]).toEqual([['saved.txt', 'write']]);
  expect(pending.text).toContain('unknown.txt');
  expect(pending.text).toContain('command');
});
