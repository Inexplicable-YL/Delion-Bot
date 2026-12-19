import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { getCurrentSystemMessage } from '@earendil-works/pi-ai';
import { estimateTokens } from '@earendil-works/pi-coding-agent';
import { expect, it } from 'vitest';
import { fitHistoryWindow } from '../../../../src/core/agent/context/history-window';
import { messageTokens } from '../../../../src/core/agent/context/context-usage';
import { resultRef } from '../../../../src/core/agent/context/result-history';

function result(id: string, size: number) {
  return {
    role: 'toolResult' as const,
    toolName: 'command',
    toolCallId: id,
    timestamp: 1,
    isError: false,
    content: [{ type: 'text' as const, text: 'a'.repeat(size) }],
  };
}
const user = (size: number) => ({ role: 'user' as const, content: 'u'.repeat(size), timestamp: 1 });
const fit = (messages: AgentMessage[], limit = 4096) =>
  fitHistoryWindow(
    messages,
    limit,
    (m) => messageTokens(m, estimateTokens),
    getCurrentSystemMessage,
  );

it('reclaims only older recoverable results when all individually affordable parts add up to an oversized request', () => {
  const old = result('old', 7200);
  const current = result('current', 3600);
  const history = [user(1800), old, user(6000), current];
  const original = structuredClone(history);
  const output = fit(history);
  expect(output.tokens).toBeLessThanOrEqual(4096);
  expect(output.messages[1]).not.toEqual(old);
  expect(JSON.stringify(output.messages[1])).toContain(resultRef(old));
  expect(output.messages.slice(2)).toEqual(history.slice(2));
  expect(history).toEqual(original);
  expect(fit(history, 128000).messages).toBe(history);
  const extended = fit([...history, user(64)]);
  expect(extended.messages.slice(0, history.length)).toEqual(output.messages);
});

it('keeps permission state, user messages, failed work and the active tool round intact even above the limit', () => {
  const policy = {
    role: 'custom' as const,
    customType: 'delion-permissions',
    content: 'p'.repeat(4000),
    timestamp: 1,
    details: undefined,
    display: false,
  };
  const history = [
    policy,
    { ...result('failed', 6000), isError: true },
    user(5000),
    result('recent', 5000),
  ];
  const output = fit(history);
  expect(output.tokens).toBeGreaterThan(4096);
  expect(output.messages).toBe(history);
});

it('counts replaced system sections once and keeps the original transcript below pressure', () => {
  const system = {
    role: 'system' as const,
    content: '',
    sections: { project: 'x'.repeat(18000) },
    timestamp: 0,
  };
  const replacement = { ...system, sections: { project: 'short' } };
  const history = [system, user(2000), result('old', 3000), replacement, user(2000)];
  expect(fit(history).messages).toBe(history);
  expect(fit(history).tokens).toBeLessThan(4096);
});
