import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { expect, it } from 'vitest';
import { recallOutput, resultRef } from '../../../../src/core/agent/session/result-history';
import { trimOlderResults } from '../../../../src/core/agent/session/result-budget';

const output = (timestamp: number, text: string, toolName = 'command') => ({
  role: 'toolResult' as const,
  toolCallId: 'call',
  toolName,
  timestamp,
  isError: false,
  content: [{ type: 'text' as const, text }],
});
const entry = (message: AgentMessage): SessionEntry => ({
  type: 'message',
  id: 'entry',
  timestamp: '2026-01-01',
  parentId: null,
  message,
});

it('recovers the exact recorded output across compression and Unicode page boundaries without replaying the call', () => {
  const text = 'a'.repeat(16_383) + String.fromCodePoint(0x1f30d) + 'tail';
  const message = output(1, text);
  const messages = [message, ...Array.from({ length: 15 }, (_, i) => output(2 + i, 'other'))];
  const trimmed = trimOlderResults(messages, 8000)[0] as typeof message;
  const ref = resultRef(message);
  expect(trimmed.content[0]?.text).toContain(ref);
  const branch = messages.map(entry);
  const first = recallOutput(branch, { ref });
  if (!('text' in first)) throw Error('missing text');
  expect(first.nextOffset).toBe(16_383);
  const second = recallOutput(branch, { ref, offset: first.nextOffset });
  if (!('text' in second)) throw Error('missing next page');
  expect(first.text + second.text).toBe(text);
  expect(() => recallOutput(branch, { ref, offset: 16_384 })).toThrow();
  expect(() => recallOutput(branch.slice(1), { ref })).toThrow();
});

it('pages a filtered result index across new writes and excludes arguments, images and private details', () => {
  const branch = Array.from({ length: 22 }, (_, i) => entry(output(i, 'private text match')));
  branch.push(
    entry(output(22, 'match', 'recall_output')),
    entry(output(23, 'match', 'session_read')),
  );
  const first = recallOutput(branch, { query: 'match' });
  if (!('items' in first)) throw Error('missing list');
  expect(first.items).toHaveLength(20);
  expect(JSON.stringify(first)).not.toContain('private');
  branch.push(entry(output(24, 'new match')));
  expect(recallOutput(branch, { before: first.before, query: 'match' })).toMatchObject({
    items: [{ timestamp: 1 }, { timestamp: 0 }],
  });
  const mixed = {
    ...output(25, 'left'),
    details: { truncated: true, data: 'private' },
    content: [
      { type: 'text' as const, text: 'left' },
      { type: 'image' as const, data: 'private', mimeType: 'image/png' },
      { type: 'text' as const, text: 'right' },
    ],
  };
  const page = recallOutput([entry(mixed)], { ref: resultRef(mixed) });
  expect(page).toMatchObject({ text: 'left\nright', imagesOmitted: 1, sourceTruncated: true });
  expect(JSON.stringify(page)).not.toContain('private');
});
