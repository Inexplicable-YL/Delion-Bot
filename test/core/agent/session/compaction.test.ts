import {
  activityCheckpoint,
  includeCheckpointFiles,
} from '../../../../src/core/agent/session/checkpoint';
import { expect, it, beforeAll } from 'vitest';
import {
  compactionWindow,
  hasCompactionProgress,
  trimOlderResults,
} from '../../../../src/core/agent/session/compaction';
import { preloadPi } from '../../../../src/core/agent/session/store';

beforeAll(preloadPi);

it('leaves room for high output without consuming the whole context', () => {
  expect(compactionWindow({ contextWindow: 128000, maxTokens: 32000 })).toBe(96000);
  expect(compactionWindow({ contextWindow: 8000, maxTokens: 8000 })).toBe(4000);
});

it('shortens old connector, domain and skill results and keeps schemas and replies intact', () => {
  const result = (toolName: string) => ({
    role: 'toolResult' as const,
    toolCallId: toolName,
    toolName,
    timestamp: 1,
    isError: false,
    content: [{ type: 'text' as const, text: 'x'.repeat(10_000) }],
  });
  const names = ['mcp_echo_srv_echo', 'delion', 'read_skill', 'tool_search', 'task', 'ask_user'];
  const messages = Array.from({ length: 16 }, (_, index) => result(names[index % names.length]!));
  const prepared = trimOlderResults(messages, 8000);
  const shortened = (index: number) =>
    (prepared[index] as { content: { text: string }[] }).content[0]!.text.includes(
      'Older output shortened',
    );
  expect([shortened(0), shortened(1), shortened(2)]).toEqual([true, true, true]);
  expect([shortened(3), shortened(4), shortened(5)]).toEqual([false, false, false]);
});

it('keeps recent outputs intact and records nested artifacts and media without their payloads', () => {
  const output = {
    role: 'toolResult' as const,
    toolCallId: '1',
    toolName: 'run_code',
    timestamp: 1,
    isError: false,
    content: [
      { type: 'text' as const, text: 'x'.repeat(10000) },
      { type: 'image' as const, mimeType: 'image/png', data: 'data' },
    ],
    nestedCalls: {
      complete: true,
      calls: [{ id: '2', name: 'write', arguments: { path: 'report.md' }, status: 'ok' as const }],
    },
  };
  const messages = Array(16).fill(output) as (typeof output)[];
  const prepared = trimOlderResults(messages, 8000);
  expect(trimOlderResults([...messages, output], 8000).slice(0, 16)).toEqual(prepared);
  expect(prepared.at(-1)).toEqual(output);
  expect(prepared[0]).not.toEqual(output);
  expect(output.content[0]?.text).toHaveLength(10000);
  expect(activityCheckpoint(messages).text).toContain('report.md');
  expect(activityCheckpoint(messages).text).toContain('image/png');
});

it('counts model-visible custom messages as progress after a compaction boundary', () => {
  const branch = [
    { type: 'compaction', id: 'c', summary: 'old', tokensBefore: 1 },
    {
      type: 'custom_message',
      id: 'notice',
      customType: 'task-notice',
      content: 'large task reply',
      display: true,
      timestamp: 1,
    },
  ] as never;

  expect(
    hasCompactionProgress(branch, 100_000, (message) => (message.role === 'custom' ? 9_000 : 0)),
  ).toBe(true);
});

it('tracks completed file calls by id including effects before a program failure', () => {
  const messages = [
    {
      role: 'assistant',
      content: [
        { type: 'toolCall', id: 'denied', name: 'write', arguments: { path: 'denied.md' } },
        { type: 'toolCall', id: 'open', name: 'read', arguments: { path: 'pending.txt' } },
        { type: 'toolCall', id: 'done', name: 'edit', arguments: { path: 'done.ts' } },
      ],
    },
    { role: 'toolResult', toolCallId: 'done', toolName: 'edit', isError: false, content: [] },
    { role: 'toolResult', toolCallId: 'denied', toolName: 'write', isError: true, content: [] },
    {
      role: 'toolResult',
      toolCallId: 'program',
      toolName: 'run_code',
      isError: true,
      content: [],
      nestedCalls: {
        calls: [
          { name: 'write', status: 'ok', arguments: { path: 'report.txt' } },
          { name: 'read', status: 'ok', arguments: { path: 'report.txt' } },
          { name: 'edit', status: 'error', arguments: { path: 'broken.ts' } },
          { name: 'delete', status: 'ok', arguments: { path: 'obsolete.txt' } },
        ],
      },
    },
  ] as never;
  const { changes, text } = activityCheckpoint(messages);
  expect(text).toContain('failed write');
  expect(text).not.toMatch(/pending.txt|broken.ts/);
  const files = {
    read: new Set(['pending.txt']),
    written: new Set(['denied.md']),
    edited: new Set<string>(),
  };
  includeCheckpointFiles(files, changes, {
    readFiles: ['old.ts', 'obsolete.txt'],
    modifiedFiles: ['prior.ts'],
  });
  expect([...files.read]).toEqual(['old.ts']);
  expect([...files.edited]).toEqual(['prior.ts', 'done.ts']);
  expect([...files.written]).toEqual(['report.txt']);
});
