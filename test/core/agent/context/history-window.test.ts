import { budgetResults } from '../../../../src/core/agent/context/result-budget';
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

it('preserves failure diagnostics and policy when only the current output needs shortening', () => {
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
  expect(output.tokens).toBeLessThanOrEqual(4096);
  expect(output.messages.slice(0, 3)).toEqual(history.slice(0, 3));
  expect(JSON.stringify(output.messages[3])).toContain(resultRef(result('recent', 5000)));
  expect(fit([...history, user(128)]).messages.slice(0, 4)).toEqual(output.messages);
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

it('retains recoverable failure boundaries across a restart and a subsequent tool round', () => {
  const failure = {
    ...result('failure', 0),
    isError: true,
    content: [
      { type: 'text' as const, text: 'failure-start:' + '\u9519\u8bef'.repeat(1800) },
      { type: 'text' as const, text: 'trace'.repeat(1600) + ':failure-end' },
    ],
  };
  const before = [user(4000), failure];
  const output = fit(before);
  expect(output.tokens).toBeLessThanOrEqual(4096);
  const preview = output.messages[1] as typeof failure;
  expect(preview.isError).toBe(true);
  const text = preview.content.map((block) => block.text).join('');
  expect(text.startsWith('failure-start:')).toBe(true);
  expect(text.endsWith(':failure-end')).toBe(true);
  expect(text).toContain(resultRef(failure));
  expect(text).not.toContain('\ufffd');
  const resumed = fit([...structuredClone(before), user(200), result('next', 1000)]);
  expect(resumed.messages.slice(0, 2)).toEqual(output.messages);
  expect(resumed.tokens).toBe(
    resumed.messages.reduce((sum, message) => sum + messageTokens(message, estimateTokens), 0),
  );
});

it('does not erase instructions or invent retrieval references to meet an impossible limit', () => {
  const unavailable = { ...result('lost', 5000), isError: true, details: { outcomeUnknown: true } };
  const nonHistorical = { ...result('state', 6000), toolName: 'get_goal' };
  const messages = [user(12000), unavailable, nonHistorical];
  const output = fit(messages);
  expect(output.tokens).toBeGreaterThan(4096);
  expect(output.messages).toBe(messages);
});

it('keeps the original page address when the latest recalled text would overflow the request', () => {
  const source = result('original', 14000);
  const page = {
    ...result('page', 11000),
    toolName: 'recall_output',
    details: { source: { ref: resultRef(source), offset: 2345 } },
  };
  const output = fit([user(7000), page]);
  expect(output.tokens).toBeLessThanOrEqual(4096);
  const preview = output.messages[1] as typeof page;
  expect(preview.content[0]!.text).toContain(resultRef(source));
  expect(preview.content[0]!.text).toContain('2345');
});

it('retains images and original references across both output and request budgets', () => {
  const image = { type: 'image' as const, data: 'AA==', mimeType: 'image/png' };
  const source = {
    ...result('bulk', 0),
    content: [
      { type: 'text' as const, text: 'start' + 'x'.repeat(30000) },
      image,
      { type: 'text' as const, text: 'end' },
    ],
  };
  const history = [user(6400), source];
  const first = budgetResults(history, 8192);
  const fitted = fit(first.messages);
  expect(fitted.messages[1]).not.toBe(first.messages[1]);
  const preview = fitted.messages[1] as typeof source;
  expect(preview.content[1]).toBe(image);
  expect(JSON.stringify(preview.content)).toContain(resultRef(source));
  expect(fitted.tokens).toBeLessThanOrEqual(4096);
  const next = budgetResults([...structuredClone(history), user(40), result('tiny', 16)], 8192);
  expect(fit(next.messages).messages.slice(0, 2)).toEqual(fitted.messages);
});

it('drops only older media when a new attachment displaces a prior screenshot', () => {
  const image = {
    type: 'image' as const,
    mimeType: 'image/png',
    data: Buffer.from('47494638396100080008', 'hex').toString('base64'),
  };
  const first = {
    role: 'user' as const,
    content: [image, { type: 'text' as const, text: 'previous' }],
    timestamp: 1,
  };
  const last = {
    role: 'user' as const,
    content: [image, { type: 'text' as const, text: 'current' }],
    timestamp: 2,
  };
  const view = fit([first, last], 6500);
  expect(view.tokens).toBeLessThan(6500);
  expect(view.messages[1]).toBe(last);
  expect(view.messages[0]).toMatchObject({ content: [{ type: 'text' }, { text: 'previous' }] });
  expect(first.content[0]).toBe(image);
});

it('keeps structured result status and a route to complete data when nested arrays exceed the budget', () => {
  const payload = JSON.stringify({
    rows: Array.from({ length: 2000 }, (_, i) => ({ value: i })),
    total: 2000,
    hasMore: true,
  });
  const response = {
    ...result('page', 0),
    toolName: 'delion',
    content: [{ type: 'text' as const, text: payload }],
  };
  const fitted = fit([user(1200), response]);
  expect(fitted.tokens).toBeLessThan(4096);
  const block = fitted.messages[1];
  if (block?.role !== 'toolResult' || block.content[0]?.type !== 'text') throw Error();
  expect(block.content[0].text).toContain(resultRef(response));
  expect(JSON.parse(block.content[0].text.trim().split('\n').at(-1)!)).toMatchObject({
    partial: true,
    preview: { total: 2000, hasMore: true },
  });
});
