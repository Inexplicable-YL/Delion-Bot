import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { expect, it } from 'vitest';
import { trimOlderResults } from '../../../../src/core/agent/context/result-budget';

function result(id: number, bytes: number) {
  return {
    role: 'toolResult' as const,
    toolName: 'command',
    toolCallId: String(id),
    timestamp: id,
    isError: false,
    content: [{ type: 'text' as const, text: 'x'.repeat(bytes) }],
  };
}

function outputBytes(messages: AgentMessage[]) {
  let bytes = 0;
  for (const message of messages) {
    if (message.role !== 'toolResult') continue;
    for (const block of message.content)
      if (block.type === 'text') bytes += Buffer.byteLength(block.text);
  }
  return bytes;
}

it('preserves request bytes across long runs of small calls and unrelated messages', () => {
  const first = result(1, 8000);
  const history: AgentMessage[] = [first];
  for (let i = 2; i < 100; i++) {
    history.push({ role: 'user', content: 'continue', timestamp: i }, result(i, 50));
  }
  expect(trimOlderResults(history, 8000)).toEqual(history);
});

it('replays the same output cuts on resume and keeps the prefix stable after pressure subsides', () => {
  const history = [result(1, 12000), result(2, 9000), result(3, 20000)];
  const request = trimOlderResults(history, 8000);
  expect(outputBytes(request)).toBeLessThanOrEqual(16000);
  const resumed = structuredClone(history);
  for (let i = 4; i < 24; i++) resumed.push(result(i, 50));
  expect(trimOlderResults(resumed, 8000).slice(0, history.length)).toEqual(request);
  expect(trimOlderResults(resumed, 64000)).toEqual(resumed);
  expect(trimOlderResults(resumed, 2048).at(-1)).toEqual(resumed.at(-1));
});

it('keeps a bounded request and room for the latest result even with dense tool history', () => {
  const history = Array.from({ length: 500 }, (_, index) => result(index, (index * 57) % 499));
  const tail = result(500, 1400);
  const prepared = trimOlderResults([...history, tail], 2048);
  expect(outputBytes(prepared)).toBeLessThanOrEqual(4096);
  expect(prepared.at(-1)).toBe(tail);
  expect(prepared).toHaveLength(history.length + 1);
});
