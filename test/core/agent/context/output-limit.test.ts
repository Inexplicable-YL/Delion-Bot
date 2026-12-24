import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { expect, it } from 'vitest';
import {
  decideOutputLimitRecovery,
  emptyReply,
  emptyReplyDisposition,
  outputLimitMode,
  OUTPUT_BUDGET_RETRIES,
  reasoningExhausted,
} from '../../../../src/core/agent/context/output-limit';
import { isCompleteSystemReminderBlock } from '../../../../src/core/agent/context/system-reminder';

const usage = {
  input: 10,
  output: 200,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 210,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function assistant(
  stopReason: 'stop' | 'length' | 'error' = 'length',
  content: Extract<AgentMessage, { role: 'assistant' }>['content'] = [],
  api = 'openai-completions',
): AgentMessage {
  return {
    role: 'assistant',
    api,
    provider: 'test',
    model: 'model',
    stopReason,
    content,
    timestamp: 1,
    usage,
  } as AgentMessage;
}

it('asks the model to continue when reasoning exhausts the output limit', () => {
  const message = assistant('length', [{ type: 'thinking', thinking: 'still reasoning' }]);
  expect(outputLimitMode(message)).toBe('reasoning');
  expect(reasoningExhausted(message)).toBe(true);
  const decision = decideOutputLimitRecovery(message, 0);
  expect(decision).toMatchObject({ kind: 'retry', attempts: 1, mode: 'reasoning' });
  if (decision.kind !== 'retry') throw new Error('expected retry');
  expect(decision.prompt).toContain('whole output budget');
  expect(isCompleteSystemReminderBlock(decision.prompt)).toBe(true);
});

it('distinguishes a tool call cut off by the output limit and uses its own prompt', () => {
  const message = assistant('length', [
    { type: 'toolCall', id: 'call', name: 'write', arguments: { path: 'a' } },
  ]);
  expect(outputLimitMode(message)).toBe('tool_call');
  expect(reasoningExhausted(message)).toBe(false);
  const decision = decideOutputLimitRecovery(message, 1);
  expect(decision).toMatchObject({ kind: 'retry', attempts: 2, mode: 'tool_call' });
  if (decision.kind !== 'retry') throw new Error('expected retry');
  expect(decision.prompt).toContain('writing a tool call');
  expect(decision.prompt).not.toContain('whole output budget');
  expect(isCompleteSystemReminderBlock(decision.prompt)).toBe(true);
});

it('stops retrying after the configured limit and ignores responses with visible text', () => {
  const cutOff = assistant('length', []);
  expect(decideOutputLimitRecovery(cutOff, OUTPUT_BUDGET_RETRIES)).toEqual({
    kind: 'exhausted',
    attempts: OUTPUT_BUDGET_RETRIES,
    mode: 'reasoning',
  });
  expect(decideOutputLimitRecovery(cutOff, 1, 1).kind).toBe('exhausted');
  expect(
    decideOutputLimitRecovery(assistant('length', [{ type: 'text', text: 'partial answer' }]), 0),
  ).toEqual({ kind: 'none' });
  expect(decideOutputLimitRecovery(assistant('stop', []), 0)).toEqual({ kind: 'none' });
  expect(decideOutputLimitRecovery(undefined, 0)).toEqual({ kind: 'none' });
  expect(outputLimitMode({ role: 'user', content: 'hi', timestamp: 1 })).toBeUndefined();
});

it('classifies empty replies that count against the output budget', () => {
  const empty = assistant('stop', []);
  expect(emptyReply(empty)).toBe(true);
  expect(emptyReplyDisposition(empty)).toBe('retry');
  expect(emptyReplyDisposition(assistant('stop', [{ type: 'text', text: ' ' }]))).toBe('retry');
  expect(emptyReplyDisposition(assistant('stop', [], 'anthropic-messages'))).toBe('final');
  expect(emptyReplyDisposition(assistant('stop', [], 'openai-responses'))).toBe('final');
  expect(
    emptyReply(assistant('stop', [{ type: 'toolCall', id: 'a', name: 'ls', arguments: {} }])),
  ).toBe(false);
  expect(emptyReply(assistant('error', []))).toBe(false);
  expect(emptyReply(undefined)).toBe(false);
});
