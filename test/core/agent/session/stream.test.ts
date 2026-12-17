import { expect, it } from 'vitest';
import type { AssistantMessage } from '@earendil-works/pi-ai';
import { streamReply, type ReplyStream } from '../../../../src/core/agent/session/stream';

function partialReply(content: AssistantMessage['content']): AssistantMessage {
  return {
    role: 'assistant',
    api: 'openai-completions',
    provider: 'openai',
    model: 'test',
    timestamp: 1,
    stopReason: 'pending',
    content,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
}

it('keeps partial tool arguments out of the stream and delivers the completed call', () => {
  const state: ReplyStream = { streamedAt: 0 };
  const toolCall = { type: 'toolCall' as const, id: '1', name: 'read', arguments: { path: 'a' } };
  const partial = partialReply([toolCall]);
  const snapshot = () => ({
    role: 'assistant' as const,
    content: '',
    toolResults: [{ id: '1', name: 'read', input: toolCall.arguments }],
  });
  const block = { contentIndex: 0, partial };
  expect(
    streamReply(state, 's', undefined, { ...block, type: 'toolcall_delta', delta: 'a' }, snapshot),
  ).toBeUndefined();
  expect(
    streamReply(state, 's', undefined, { ...block, type: 'toolcall_end', toolCall }, snapshot),
  ).toMatchObject({ message: snapshot() });
});

it('sends a baseline then only the new output for a growing text block', () => {
  const state: ReplyStream = { streamedAt: 0 };
  let snapshots = 0;
  let sent = 0;
  let cumulative = 0;
  for (let i = 1; i <= 100; i++) {
    state.streamedAt = 0;
    const text = 'x'.repeat(i * 1000);
    const partial = partialReply([{ type: 'text', text }]);
    const message = {
      role: 'assistant' as const,
      startedAt: 1,
      content: text,
      parts: [{ type: 'text' as const, text }],
    };
    const frame = streamReply(
      state,
      'test',
      undefined,
      { type: 'text_delta', partial, delta: text.slice(-1000), contentIndex: 0 },
      () => {
        snapshots++;
        return message;
      },
    )!;
    sent += Buffer.byteLength(JSON.stringify(frame));
    cumulative += Buffer.byteLength(JSON.stringify({ sessionId: 'test', message }));
    if ('delta' in frame) expect(frame.delta.offset).toBe((i - 1) * 1000);
  }
  expect(snapshots).toBe(1);
  expect(sent).toBeLessThan(cumulative / 50);
});

it('replaces a rewritten partial response before resuming incremental delivery', () => {
  const state: ReplyStream = { streamedAt: 0 };
  const update = (text: string) => {
    state.streamedAt = 0;
    const partial = partialReply([{ type: 'text', text }]);
    return streamReply(
      state,
      's',
      undefined,
      { type: 'text_delta', contentIndex: 0, partial, delta: text.slice(-1) },
      () => ({ role: 'assistant', startedAt: 1, content: text, parts: [{ type: 'text', text }] }),
    );
  };
  expect(update('old')).toMatchObject({ message: { content: 'old' } });
  expect(update('new start')).toMatchObject({ message: { content: 'new start' } });
  expect(update('new start!')).toMatchObject({ delta: { offset: 9, text: '!' } });
});
