import { OutputWriter } from '../../../../../src/core/agent/turn/execution/output-writer';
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

it('isolates delivered snapshots from subsequent changes to a shared provider message', () => {
  const writer = new OutputWriter();
  const item = { ...call, arguments: { path: 'before' } };
  const message = {
    ...partial,
    content: [{ type: 'text' as const, text: 'before' }, item],
    usage: structuredClone(partial.usage),
  };
  const frame = writer.accept({
    type: 'toolcall_delta',
    contentIndex: 1,
    delta: '{',
    partial: message,
  });
  item.arguments.path = 'after';
  message.usage.cost.input = 3;
  message.content.splice(0, 1);
  expect(frame).toMatchObject({
    partial: {
      content: [{ text: 'before' }, { arguments: { path: 'before' } }],
      usage: { cost: { input: 0 } },
    },
  });
  expect(JSON.stringify(writer.stats)).not.toMatch(/before|after/);
});
it('suppresses redacted text throughout a block and preserves the opaque signature for replay', () => {
  const writer = new OutputWriter();
  const reasoning = {
    type: 'thinking' as const,
    redacted: true,
    thinking: 'hidden',
    thinkingSignature: 'signed',
  };
  const message = { ...partial, content: [reasoning] };
  const frame = writer.accept({
    type: 'thinking_delta',
    contentIndex: 0,
    delta: 'hidden',
    partial: message,
  });
  expect(JSON.stringify(frame)).not.toContain('hidden');
  reasoning.redacted = false;
  const end = writer.accept({
    type: 'thinking_end',
    contentIndex: 0,
    content: 'hidden',
    partial: message,
  });
  expect(JSON.stringify(end)).not.toContain('hidden');
  expect(writer.finish({ ...message, stopReason: 'stop' })).toMatchObject({
    content: [{ thinking: '', redacted: true, thinkingSignature: 'signed' }],
  });
  expect(writer.stats).toMatchObject({ suppressed: 2, terminal: true, thinkingBytes: 0 });
});
it('rejects malformed frames before forwarding any metadata or invoking getters', () => {
  const writer = new OutputWriter();
  let accessed = false;
  const input = {
    ...partial,
    get content() {
      accessed = true;
      return [];
    },
  };
  expect(() => writer.accept({ type: 'start', partial: input })).toThrow(/invalid_frame/);
  expect(accessed).toBe(false);
  expect(() => writer.finish({ ...partial, stopReason: 'stop' })).toThrow(/invalid_frame/);
  for (const usage of [
    { ...partial.usage, input: -1 },
    { ...partial.usage, output: Infinity },
    { ...partial.usage, cost: { ...partial.usage.cost, total: NaN } },
  ])
    expect(() =>
      new OutputWriter().accept({ type: 'start', partial: { ...partial, usage } }),
    ).toThrow(/invalid_usage/);
  expect(() => new OutputWriter().accept({ type: 'unexpected' } as never)).toThrow(/invalid_frame/);
  expect(() => new OutputWriter().finish(partial)).toThrow(/invalid_metadata/);
});
it('measures cumulative UTF-8 output even in a different partial block', () => {
  const writer = new OutputWriter({ maxBytes: 5 });
  const frame = {
    ...partial,
    content: [
      { type: 'text' as const, text: '\ud83d' },
      { type: 'text' as const, text: 'a' },
    ],
  };
  const next = () =>
    writer.accept({ type: 'text_delta', contentIndex: 1, delta: 'a', partial: frame });
  next();
  frame.content[0]!.text += '\udc32';
  next();
  expect(writer.stats.peakBytes).toBe(5);
  frame.content[0]!.text += 'b';
  expect(next).toThrow(/output_limit/);
});
it('keeps namespaces and argument failures bound to a completed call', () => {
  for (const extra of [{ namespace: 'other' }, { argumentsError: 'incomplete' }]) {
    const writer = new OutputWriter();
    writer.accept({ type: 'toolcall_end', contentIndex: 0, toolCall: call, partial });
    expect(() =>
      writer.finish({ ...partial, stopReason: 'toolUse', content: [{ ...call, ...extra }] }),
    ).toThrow(/changed_/);
  }
});
