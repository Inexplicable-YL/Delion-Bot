import { beforeAll, expect, it } from 'vitest';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { preloadPi, requirePiSync } from '../../../../src/core/agent/session/store';
import { resultRef } from '../../../../src/core/agent/context/result-history';
import { summaryRequests } from '../../../../src/core/agent/context/summary-request';

beforeAll(preloadPi);

const assistantFields = {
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
} as const;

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
      ...assistantFields,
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
  expect(output.messagesToSummarize).toContainEqual(messages[0]);
  expect(output.messagesToSummarize.slice(-2)).toEqual(recent);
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

function parallelBatch(size: number) {
  const calls = Array.from({ length: size }, (_, index) => ({
    type: 'toolCall' as const,
    id: 'call-' + index,
    name: 'command',
    arguments: { command: 'build ' + index },
  }));
  const assistant: Extract<AgentMessage, { role: 'assistant' }> = {
    ...assistantFields,
    role: 'assistant',
    timestamp: 1,
    stopReason: 'toolUse',
    content: calls,
  };
  const results: Extract<AgentMessage, { role: 'toolResult' }>[] = calls.map((call, index) => ({
    role: 'toolResult',
    timestamp: 2,
    toolName: call.name,
    toolCallId: call.id,
    isError: false,
    content: [{ type: 'text', text: 'output-' + index }],
    details: { command: { exitCode: index === 0 ? 9 : 0 } },
  }));
  return { assistant, results };
}

it('associates parallel outcomes with calls in the serialized summary and keeps saved messages intact', () => {
  const { assistant, results } = parallelBatch(3);
  const inputs = [user('build'), assistant, results[2]!, results[0]!];
  const original = structuredClone(inputs);
  const output = summaryRequests({ messagesToSummarize: inputs, turnPrefixMessages: [] }, 4096)!;
  const transcript = serialized(output.messagesToSummarize);
  const records = output.messagesToSummarize.flatMap((message) =>
    message.role === 'toolResult'
      ? message.content
          .slice(0, 1)
          .flatMap((block) => (block.type === 'text' ? [JSON.parse(block.text)] : []))
      : [],
  );
  expect(records).toMatchObject([
    { call: 1, outcome: 'nonzero_exit', outputRef: resultRef(results[0]!) },
    { call: 2, outcome: 'unknown' },
    { call: 3, outcome: 'returned', outputRef: resultRef(results[2]!) },
  ]);
  expect(records[1]).not.toHaveProperty('outputRef');
  expect(transcript.indexOf('output-0')).toBeLessThan(transcript.indexOf('output-2'));
  expect(transcript).toContain(resultRef(results[0]!));
  expect(inputs).toEqual(original);
});

it('retains actionable outcomes from oversized batches in both requests ahead of bulk narration', () => {
  const { assistant, results } = parallelBatch(180);
  const missing = { ...results[1]!, isError: true, details: { outcomeUnknown: true } };
  const text: AgentMessage = {
    ...assistantFields,
    role: 'assistant',
    timestamp: 4,
    stopReason: 'stop',
    content: [{ type: 'text', text: 'filler'.repeat(10000) }],
  };
  const messages = [
    user('verify targets'),
    assistant,
    results[0]!,
    missing,
    ...results.slice(2),
    text,
  ];
  const output = summaryRequests(
    {
      messagesToSummarize: messages,
      turnPrefixMessages: messages,
      previousSummary: 'old'.repeat(10000),
    },
    4096,
  )!;
  for (const [index, batch] of [output.messagesToSummarize, output.turnPrefixMessages].entries()) {
    const transcript = serialized(batch);
    expect(
      Buffer.byteLength(transcript + (index ? '' : output.previousSummary)),
    ).toBeLessThanOrEqual(9216);
    expect(transcript).toContain('verify targets');
    expect(transcript).toContain(resultRef(results[0]!));
    expect(transcript).not.toContain(resultRef(missing));
    const records = transcript
      .split('\n')
      .filter((line) => line.startsWith('{'))
      .map((line) => JSON.parse(line));
    expect(records).toContainEqual(expect.objectContaining({ call: 2, outcome: 'unknown' }));
    expect(records).toContainEqual(
      expect.objectContaining({ call: 1, outcome: 'nonzero_exit', command: { exitCode: 9 } }),
    );
    expect(batch.some((message) => message.role === 'toolResult')).toBe(false);
  }
});

it('scopes reused ids to one exchange and preserves child failures behind a successful program response', () => {
  const { assistant, results } = parallelBatch(1);
  const program = {
    ...assistant,
    content: [
      {
        type: 'toolCall' as const,
        id: 'call-0',
        name: 'run_code',
        arguments: { code: 'run checks' },
      },
    ],
  };
  const result = {
    ...results[0]!,
    timestamp: 15,
    toolName: 'run_code',
    nestedCalls: {
      complete: true,
      calls: [
        { id: 'a', name: 'read', status: 'ok' as const },
        { id: 'b', name: 'command', status: 'ok' as const },
      ],
    },
    details: { executionFacts: { b: { command: { exitCode: 2 } } } },
  };
  const output = summaryRequests(
    { messagesToSummarize: [assistant, results[0]!, program, result], turnPrefixMessages: [] },
    4096,
  )!;
  const records = output.messagesToSummarize.flatMap((message) =>
    message.role === 'toolResult'
      ? message.content
          .slice(0, 1)
          .flatMap((block) => (block.type === 'text' ? [JSON.parse(block.text)] : []))
      : [],
  );
  expect(records).toMatchObject([
    { tool: 'command', outputRef: resultRef(results[0]!), outcome: 'nonzero_exit' },
    {
      tool: 'run_code',
      outputRef: resultRef(result),
      childIssues: 1,
      firstCallOffset: 1,
      issues: ['nonzero_exit'],
    },
  ]);
});

it('pairs results across intervening notices without consuming standalone outcomes from a split prefix', () => {
  const { assistant, results } = parallelBatch(2);
  const notice: AgentMessage = {
    role: 'custom',
    customType: 'nisyro-task',
    content: 'job-status',
    display: false,
    details: undefined,
    timestamp: 2,
  };
  const history = [assistant, notice, results[1]!, results[0]!];
  const output = summaryRequests(
    { messagesToSummarize: history, turnPrefixMessages: [results[1]!] },
    8192,
  )!;
  const transcript = serialized(output.messagesToSummarize);
  expect(transcript).toContain(resultRef(results[0]!));
  expect(transcript).toContain(resultRef(results[1]!));
  expect(transcript).toContain('job-status');
  expect(transcript.split('output-1')).toHaveLength(2);
  expect(serialized(output.turnPrefixMessages)).toContain('output-1');
  expect(history[1]).toBe(notice);
});
