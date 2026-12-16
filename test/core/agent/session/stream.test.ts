import { expect, it } from 'vitest';
import type { AssistantMessage } from '@earendil-works/pi-ai';
import { streamReply, type ReplyStream } from '../../../../src/core/agent/session/stream';

it('sends a baseline then only the new output for a growing text block', () => {
  const state: ReplyStream = { streamedAt: 0 };
  let snapshots = 0;
  let sent = 0;
  let cumulative = 0;
  for (let i = 1; i <= 100; i++) {
    state.streamedAt = 0;
    const text = 'x'.repeat(i * 1000);
    const partial = { timestamp: 1, content: [{ type: 'text', text }] } as AssistantMessage;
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
