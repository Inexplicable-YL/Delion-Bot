import { resultRef } from '../../../../src/core/agent/context/result-history';
import { trimSummary } from '../../../../src/core/agent/context/trim-summary';
import { encodeMeta } from '../../../../src/core/agent/session/message-input';
import {
  trimOlderResults,
  prepareSummaryResults,
} from '../../../../src/core/agent/context/result-budget';
import {
  activityCheckpoint,
  includeCheckpointFiles,
} from '../../../../src/core/agent/context/checkpoint';
import { expect, it, beforeAll } from 'vitest';
import {
  compactionWindow,
  hasCompactionProgress,
} from '../../../../src/core/agent/context/compaction';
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
  const names = ['mcp_echo_srv_echo', 'nisyro', 'read_skill', 'tool_search', 'task', 'ask_user'];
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
  const withinBudget = trimOlderResults(messages, 100000);
  expect(trimOlderResults([...messages, output], 100000).slice(0, 16)).toEqual(withinBudget);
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
  expect(text).toContain('pending.txt');
  expect(changes.has('pending.txt')).toBe(false);
  expect(text).not.toContain('broken.ts');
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
  expect([...files.edited]).toEqual(['prior.ts', 'done.ts', 'obsolete.txt']);
  expect([...files.written]).toEqual(['report.txt']);
});

it('shares one byte budget across tool text blocks and keeps images and output references', () => {
  const image = { type: 'image' as const, mimeType: 'image/png', data: 'image' };
  const ref = 'full_output_path: /artifacts/output.log';
  const result = {
    role: 'toolResult' as const,
    toolName: 'mcp_results',
    toolCallId: 'abc',
    isError: false,
    timestamp: 1,
    content: [
      { type: 'text' as const, text: 'first' },
      image,
      ...Array.from({ length: 20 }, () => ({
        type: 'text' as const,
        text: String.fromCodePoint(0x1f30d).repeat(200),
      })),
      { type: 'text' as const, text: ref },
    ],
  };
  const output = trimOlderResults(Array(16).fill(result), 8000)[0] as typeof result;
  const text = output.content
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('');
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(1024);
  expect(text.startsWith('first')).toBe(true);
  expect(text.endsWith(ref)).toBe(true);
  expect(text).not.toContain('\ufffd');
  expect(output.content).toContain(image);
  expect(result.content).toHaveLength(23);
});

it('redistributes unused summary capacity without shortening instructions or small results', () => {
  const result = (text: string, id: string) => ({
    role: 'toolResult' as const,
    toolName: 'command',
    toolCallId: id,
    timestamp: 1,
    isError: false,
    content: [{ type: 'text' as const, text }],
  });
  const small = result('status', 'a');
  const request = { role: 'user' as const, content: 'preserve '.repeat(2000), timestamp: 1 };
  const messages = [
    request,
    small,
    result('x'.repeat(100000), 'b'),
    result('y'.repeat(100000), 'c'),
  ];
  const prepared = prepareSummaryResults(messages, 8192);
  expect(prepared[0]).toBe(request);
  expect(prepared[1]).toBe(small);
  const sizes = prepared.flatMap((message) =>
    message.role === 'toolResult'
      ? message.content.flatMap((block) =>
          block.type === 'text' ? [Buffer.byteLength(block.text)] : [],
        )
      : [],
  );
  expect(sizes.reduce((sum, size) => sum + size)).toBeLessThanOrEqual(8192);
  expect(Math.min(...sizes.slice(1))).toBeGreaterThan(4000);
  expect(prepareSummaryResults(prepared, 8192)).toEqual(prepared);
});

it('budgets generated edits and scripts on summary copies while preserving call identities', () => {
  const long = 'a'.repeat(90000);
  const message = {
    role: 'assistant',
    content: [
      {
        type: 'toolCall',
        id: 'a',
        name: 'edit',
        arguments: { path: 'index.ts', oldText: long, newText: long },
      },
      { type: 'toolCall', id: 'b', name: 'run_code', arguments: { code: long } },
    ],
  };
  const [copy] = prepareSummaryResults([message] as never, 8192);
  expect(copy).toMatchObject({
    content: [{ id: 'a', arguments: { path: 'index.ts' } }, { id: 'b' }],
  });
  expect(Buffer.byteLength(JSON.stringify(copy))).toBeLessThan(9000);
  expect(message.content[0]!.arguments.oldText).toHaveLength(90000);
  expect(message.content[1]!.arguments.code).toHaveLength(90000);
});

it('carries the latest real request through repeated trims without nesting generated summaries', () => {
  const body = 'initial requirement ' + 'x'.repeat(9000) + ' final constraint';
  const first = trimSummary({
    messages: [
      {
        role: 'user',
        content: encodeMeta({ turnId: 'secret', body }) + 'large attachment preview ' + body,
        timestamp: 1,
      },
      {
        role: 'assistant',
        stopReason: 'stop',
        content: [
          { type: 'thinking', thinking: 'private thoughts' },
          { type: 'text', text: 'verified build' },
        ],
      },
    ] as never,
    previousSummary: 'original summary',
    previousDetails: undefined,
    activity: 'edit index.ts',
    overflow: true,
    window: 8192,
  });
  expect(first.trim.request.startsWith('initial requirement')).toBe(true);
  expect(first.trim.request.endsWith('final constraint')).toBe(true);
  expect(first.trim.reply).toBe('verified build');
  expect(first.summary).not.toMatch(/secret|private thoughts|attachment preview/);
  let current = first;
  for (let i = 0; i < 6; i++)
    current = trimSummary({
      messages: [],
      previousSummary: current.summary,
      previousDetails: { trim: current.trim },
      activity: '',
      overflow: true,
      window: 8192,
    });
  expect(current).toEqual(first);
  const next = trimSummary({
    messages: [{ role: 'user', content: 'new direction', timestamp: 2 }],
    previousSummary: current.summary,
    previousDetails: { trim: current.trim },
    activity: 'read new.txt',
    overflow: false,
    window: 8192,
  });
  expect(next.trim).toEqual({
    request: 'new direction',
    reply: '',
    activity: 'read new.txt',
    summary: 'original summary',
  });
});

it('retains the original request and subsequent corrections from the same turn across trim boundaries', () => {
  const user = (turnId: string, body: string) => ({
    role: 'user' as const,
    content: encodeMeta({ turnId, body }) + 'extra file preview ' + body,
    timestamp: 1,
  });
  const options = { window: 8192, activity: '', overflow: true };
  const first = trimSummary({
    ...options,
    previousDetails: undefined,
    messages: [
      user('other', 'unrelated'),
      user('current', 'refactor the parser'),
      user('current', 'preserve the public API'),
    ],
  });
  const second = trimSummary({
    ...options,
    previousDetails: { trim: first.trim },
    previousSummary: first.summary,
    messages: [user('current', 'also run the tests')],
  });
  expect(second.trim.request).toBe(
    'refactor the parser\n\npreserve the public API\n\nalso run the tests',
  );
  const third = trimSummary({
    ...options,
    previousDetails: { trim: second.trim },
    previousSummary: second.summary,
    messages: [user('later', 'review a different project')],
  });
  expect(third.trim.request).toBe('review a different project');
});

it('fits native batch edits to the smaller summary window without mutating original replacements', () => {
  const edits = [{ oldText: 'a'.repeat(90000), newText: 'b'.repeat(90000) }];
  const message = {
    role: 'assistant' as const,
    content: [
      {
        type: 'toolCall' as const,
        id: 'replace',
        name: 'edit',
        arguments: { path: 'example.ts', edits },
      },
    ],
  };
  const [prepared] = prepareSummaryResults(
    [message as never],
    compactionWindow({ contextWindow: 16384, maxTokens: 8192 }),
  );
  expect(Buffer.byteLength(JSON.stringify(prepared))).toBeLessThan(9000);
  expect(prepared).toMatchObject({
    content: [{ id: 'replace', arguments: { path: 'example.ts' } }],
  });
  expect(message.content[0]!.arguments.edits[0]!.newText).toHaveLength(90000);
});

it('bounds simultaneous fresh results and large errors while retaining recent text and recovery handles', () => {
  const output = (timestamp: number, text: string, isError = false) => ({
    role: 'toolResult' as const,
    toolName: 'command',
    toolCallId: String(timestamp),
    timestamp,
    isError,
    content: [{ type: 'text' as const, text }],
  });
  const huge = String.fromCodePoint(0x1f30d).repeat(20000);
  const messages = [output(1, huge), output(2, huge, true), output(3, 'small result')];
  const prepared = trimOlderResults(messages, 8000) as typeof messages;
  const texts = prepared.map((message) => message.content[0]!.text);
  expect(texts.reduce((sum, text) => sum + Buffer.byteLength(text), 0)).toBeLessThanOrEqual(16000);
  expect(prepared[2]).toBe(messages[2]);
  expect(prepared[1]?.isError).toBe(true);
  for (const text of texts.slice(0, 2)) {
    expect(text).toContain('recall_output');
    expect(text.isWellFormed()).toBe(true);
  }
  expect(messages[1]?.content[0]?.text).toBe(huge);
});

it('retains direct and nested execution evidence without embedding output in a checkpoint', () => {
  const direct = {
    role: 'toolResult' as const,
    toolName: 'command',
    toolCallId: 'build',
    timestamp: 1,
    isError: true,
    content: [{ type: 'text' as const, text: 'private output' }],
    details: { command: { exitCode: 124, timedOut: true } },
  };
  const program = {
    ...direct,
    toolName: 'run_code',
    toolCallId: 'check',
    isError: false,
    details: {
      executionFacts: {
        check: { command: { exitCode: 17 } },
        page: {
          task: {
            kind: 'bash',
            taskId: 'job',
            status: 'failed',
            timedOut: true,
            errorCode: 'BACKGROUND_RUNTIME_LIMIT',
          },
        },
      },
    },
    nestedCalls: {
      complete: true,
      calls: [
        { id: 'check', name: 'command', arguments: {}, status: 'ok' as const },
        { id: 'page', name: 'task_output', arguments: {}, status: 'ok' as const },
      ],
    },
  };
  const { text } = activityCheckpoint([direct, program]);
  expect(text).toContain(resultRef(direct));
  expect(text).toContain(resultRef(program));
  expect(text).toContain('exit=124 timed out');
  expect(text).toContain('exit=17');
  expect(text).toContain('"job" failed timed out BACKGROUND_RUNTIME_LIMIT');
  expect(text).not.toContain('private output');
});

it('keeps whole activity records across repeated trims within the same turn', () => {
  const options = { window: 1024, overflow: true, messages: [] };
  const build = 'command exit=2 recall_output ref=0123456789abcdef0123';
  const check = 'command exit=0 recall_output ref=9876543210abcdef9876';
  const first = trimSummary({ ...options, previousDetails: undefined, activity: build });
  const second = trimSummary({ ...options, previousDetails: first, activity: check });
  expect(second.trim.activity.split('\n')).toEqual([build, check]);
  const next = trimSummary({
    ...options,
    previousDetails: second,
    activity: check + '\nread report.txt',
  });
  expect(next.trim.activity.split('\n')).toEqual([build, check, 'read report.txt']);
  const latest = trimSummary({
    ...options,
    previousDetails: next,
    activity: 'edit src/another-file.ts',
  });
  expect(latest.trim.activity.split('\n')).toEqual([
    check,
    'read report.txt',
    'edit src/another-file.ts',
  ]);
});

it('keeps the original result edges around images when the output itself contains the recovery marker', () => {
  const block = (text: string) => ({ type: 'text' as const, text });
  const image = { type: 'image' as const, data: 'image', mimeType: 'image/png' };
  const source = {
    role: 'toolResult' as const,
    toolName: 'command',
    toolCallId: 'build',
    timestamp: 11,
    isError: false,
    content: [block(''), image, block('')],
  };
  const marker =
    '\n[Older output shortened. Use recall_output with ref ' +
    resultRef(source) +
    ' for the saved text.]\n';
  source.content = [
    block('header' + marker + 'more'),
    block('\u{1f30d}'.repeat(500000)),
    image,
    block('tail'),
  ];
  const [prepared] = trimOlderResults([source], 4096) as (typeof source)[];
  const [head, media, tail] = prepared!.content;
  expect(media).toBe(image);
  if (head?.type !== 'text' || tail?.type !== 'text') throw Error('missing result edges');
  expect(head.text.startsWith('header' + marker + 'more')).toBe(true);
  expect(tail.text.endsWith('\ntail')).toBe(true);
  expect(head.text + tail.text).not.toContain('\ufffd');
  expect(Buffer.byteLength(head.text + '\n' + tail.text)).toBeLessThanOrEqual(8192);
});
