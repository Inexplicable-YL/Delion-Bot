import { beforeAll, expect, it } from 'vitest';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { preloadPi, requirePiSync } from '../../../../src/core/agent/session/store';
import { summaryRequests } from '../../../../src/core/agent/context/summary-request';

beforeAll(preloadPi);

function user(content: string): AgentMessage {
  return { role: 'user', content, timestamp: 1 };
}

function serialized(messages: AgentMessage[]) {
  const { serializeConversation, convertToLlm } = requirePiSync();
  return serializeConversation(convertToLlm(messages));
}

it('separately budgets the history update and split turn using the serialized transcript', () => {
  const large = String.fromCodePoint(0x1f30d).repeat(20000);
  const history = [user('a' + large + 'b'), user('latest' + large + 'constraint')];
  const prefix = [user('split' + large + 'end')];
  const source = {
    messagesToSummarize: history,
    turnPrefixMessages: prefix,
    previousSummary: 'prior' + large + 'decision',
  };
  const focus = 'focus'.repeat(100);
  const result = summaryRequests(source, 4096, focus)!;
  const first = serialized(result.messagesToSummarize);
  const second = serialized(result.turnPrefixMessages);
  expect(Buffer.byteLength(first + result.previousSummary + focus)).toBeLessThanOrEqual(9216);
  expect(Buffer.byteLength(second + focus)).toBeLessThanOrEqual(9216);
  expect(first).toContain('latest');
  expect(first).toContain('constraint');
  expect(second).toContain('split');
  expect(second).toContain('end');
  expect(result.previousSummary).toMatch(/^prior.*decision$/s);
  expect((first + second + result.previousSummary).isWellFormed()).toBe(true);
  expect(serialized(history)).toContain(large);
});

it('keeps complete tool rounds and the latest request when another round cannot fit', () => {
  const round = (id: string, value: string): AgentMessage[] => [
    {
      role: 'assistant',
      api: 'openai-completions',
      provider: 'test',
      model: 'test',
      stopReason: 'toolUse',
      usage: {
        input: 10,
        output: 10,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 20,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      timestamp: 2,
      content: [{ type: 'toolCall', id, name: 'lookup', arguments: { value } }],
    },
    {
      role: 'toolResult',
      toolCallId: id,
      toolName: 'lookup',
      content: [{ type: 'text', text: 'result-' + id }],
      timestamp: 3,
      isError: false,
    },
  ];
  const recent = round('recent', 'ok');
  const messages = [user('request'), ...round('large', 'x'.repeat(100000)), ...recent];
  const output = summaryRequests({ messagesToSummarize: messages, turnPrefixMessages: [] }, 4096)!;
  expect(output.messagesToSummarize.slice(-3)).toEqual([messages[0], ...recent]);
  expect(serialized(output.messagesToSummarize)).not.toContain('result-large');
});

it('declines a model summary when the requested focus alone consumes the usable budget', () => {
  const input = { messagesToSummarize: [user('keep')], turnPrefixMessages: [] };
  expect(summaryRequests(input, 4096, 'x'.repeat(16000))).toBeUndefined();
  expect(summaryRequests(input, 4096)?.messagesToSummarize).toEqual(input.messagesToSummarize);
});

it('retains a long previous summary when the rest of the history fits alongside it', () => {
  const previousSummary = 'a'.repeat(6000);
  const input = { previousSummary, messagesToSummarize: [user('small')], turnPrefixMessages: [] };
  expect(summaryRequests(input, 4096)).toEqual(input);
});
