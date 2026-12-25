import { it, expect } from 'vitest';
import { type Model, type AssistantMessage } from '@earendil-works/pi-ai';
const model: Model<'openai-completions'> = {
  id: 'm',
  name: 'm',
  provider: 'test',
  api: 'openai-completions',
  baseUrl: '',
  input: ['text', 'image'],
  reasoning: false,
  contextWindow: 8000,
  maxTokens: 4096,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};
const partial: AssistantMessage = {
  role: 'assistant',
  api: model.api,
  provider: model.provider,
  model: model.id,
  content: [],
  timestamp: 1,
  stopReason: 'pending',
  usage: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { ...model.cost, total: 0 },
  },
};

import { OutputBoundary } from '../../../../../src/core/agent/turn/execution/output';
import { validateToolArguments } from '../../../../../src/core/agent/turn/execution/value';
import { shortenPtcReturnValue } from '../../../../../src/core/agent/turn/execution/structured-return';
const call = { type: 'toolCall' as const, id: 'c', name: 'read', arguments: { path: 'README.md' } };
it('rejects a changed call before running tools', () => {
  const gate = new OutputBoundary();
  gate.accept({ type: 'toolcall_end', contentIndex: 0, toolCall: call, partial });
  expect(() =>
    gate.finish({
      ...partial,
      stopReason: 'toolUse',
      content: [{ ...call, arguments: { path: 'other' } }],
    }),
  ).toThrow(/changed_arguments/);
});
it('limits arguments in both streamed and unstreamed calls', () => {
  const gate = () => new OutputBoundary({ maxArgumentBytes: 5 });
  expect(() =>
    gate().accept({ type: 'toolcall_delta', contentIndex: 0, delta: 'abcdef', partial }),
  ).toThrow(/argument_limit/);
  expect(() => gate().finish({ ...partial, content: [call] })).toThrow(/argument_limit/);
});
it('prevents duplicate execution IDs and late events', () => {
  const gate = new OutputBoundary();
  expect(() => gate.finish({ ...partial, content: [call, call] })).toThrow(/duplicate_identity/);
  expect(() => gate.accept({ type: 'start', partial })).toThrow(/invalid_sequence/);
});
it('checks JSON values without invoking getters', () => {
  let called = false;
  const arg = {
    get field() {
      called = true;
      return 1;
    },
  };
  expect(validateToolArguments(arg)).toEqual({ valid: false, issue: 'property' });
  expect(called).toBe(false);
  const circular: Record<string, unknown> = {};
  circular.field = circular;
  expect(validateToolArguments(circular)).toEqual({ valid: false, issue: 'cycle' });
  expect(validateToolArguments({ data: [null, true, '中文'] })).toMatchObject({
    valid: true,
    bytes: Buffer.byteLength(JSON.stringify({ data: [null, true, '中文'] })),
  });
});
it('retains evidence from multiple parallel results within a byte cap', () => {
  const result = shortenPtcReturnValue(
    JSON.stringify([
      { name: 'one', body: 'ab '.repeat(6000) },
      { name: 'two', body: '中文 '.repeat(3600) },
    ]),
    1024,
  );
  expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(1024);
  expect(result.text).toContain('one');
  expect(result.text).toContain('two');
  expect(result.report.mode).toBe('structured');
});

it('does not let a final rewrite reorder side effects', () => {
  const gate = new OutputBoundary();
  const second = { ...call, id: 'second' };
  gate.accept({ type: 'toolcall_end', contentIndex: 0, toolCall: call, partial });
  gate.accept({ type: 'toolcall_end', contentIndex: 1, toolCall: second, partial });
  expect(() => gate.finish({ ...partial, stopReason: 'toolUse', content: [second, call] })).toThrow(
    /changed_identity/,
  );
});
it('bounds error content, zero length floods and complete calls without deltas', () => {
  const tiny = () => new OutputBoundary({ maxBytes: 3, maxEvents: 1 });
  expect(() =>
    tiny().accept({
      type: 'error',
      reason: 'error',
      error: { ...partial, stopReason: 'error', content: [{ type: 'text', text: 'oversize' }] },
    }),
  ).toThrow(/output_limit/);
  expect(() =>
    tiny().accept({ type: 'toolcall_end', toolCall: call, partial, contentIndex: 0 }),
  ).toThrow(/output_limit/);
  const gate = tiny();
  gate.accept({ type: 'start', partial });
  expect(() => gate.accept({ type: 'text_delta', contentIndex: 0, delta: '', partial })).toThrow(
    /output_limit/,
  );
});
