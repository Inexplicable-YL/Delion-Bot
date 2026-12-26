import { expect, it, vi } from 'vitest';
import type { AssistantMessage } from '@earendil-works/pi-ai';
import { RecoveryCoordinator } from '../../../../../../src/core/agent/turn/execution/recovery/coordinator';
import type {
  RecoveryState,
  Retry,
} from '../../../../../../src/core/agent/turn/execution/recovery/policy';
function reply(kind: 'empty' | 'answer' | 'reasoning'): AssistantMessage {
  return {
    role: 'assistant',
    content: kind === 'answer' ? [{ type: 'text', text: 'complete' }] : [],
    api: 'openai-completions',
    model: 'test',
    provider: 'test',
    stopReason: kind === 'reasoning' ? 'length' : 'stop',
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    timestamp: 1,
  };
}
function fixture() {
  const state: RecoveryState = {
    cancelled: false,
    runaway: false,
    limited: false,
    halted: false,
    waiting: false,
    current: true,
    hooks: true,
    reply: reply('answer'),
  };
  const review = vi.fn(async (): Promise<string | undefined> => undefined);
  const send = vi.fn(async (_proposal: Retry) => {});
  const coordinator = new RecoveryCoordinator({ read: () => state, turnId: 's', review, send });
  return { coordinator, state, send, review };
}
it('recovers truncation following a stop hook and shares the empty retry budget', async () => {
  const f = fixture();
  f.review.mockResolvedValueOnce('verify');
  const answers = [reply('reasoning'), reply('empty'), reply('reasoning'), reply('empty')];
  f.send.mockImplementation(async () => {
    f.state.reply = answers.shift();
  });
  expect(await f.coordinator.settle()).toBe('budget');
  expect(f.send.mock.calls.map(([request]) => request.cause)).toEqual([
    'hook',
    'reasoning',
    'empty',
    'reasoning',
  ]);
  expect(JSON.stringify(f.coordinator.snapshot())).not.toContain('verify');
});
it.each(['limited', 'cancelled', 'waiting', 'halted', 'runaway'] as const)(
  'does not retry after %s changes during hook review',
  async (field) => {
    const f = fixture();
    f.review.mockImplementation(async () => {
      f.state[field] = true;
      return 'again';
    });
    await f.coordinator.settle();
    expect(f.send).not.toHaveBeenCalled();
  },
);
it('refuses stale follow-ups after a newer answer takes ownership', async () => {
  const f = fixture();
  f.review.mockImplementation(async () => {
    f.state.reply = reply('answer');
    return 'continue';
  });
  expect(await f.coordinator.settle()).toBe('replaced');
  expect(f.send).not.toHaveBeenCalled();
});
it('stops when the runtime acknowledges a retry without advancing the reply', async () => {
  const f = fixture();
  f.state.reply = reply('reasoning');
  expect(await f.coordinator.settle()).toBe('unchanged');
  expect(f.send).toHaveBeenCalledOnce();
  await expect(f.coordinator.settle()).rejects.toThrow(/already started/);
});
