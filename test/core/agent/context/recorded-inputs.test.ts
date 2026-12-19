import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { expect, it } from 'vitest';
import { activityCheckpoint } from '../../../../src/core/agent/context/checkpoint';
import { prepareRequestHistory } from '../../../../src/core/agent/context/request-history';
import {
  recallOutput,
  recallOutputTool,
  resultRef,
} from '../../../../src/core/agent/context/result-history';
import { shortenedResult } from '../../../../src/core/agent/context/result-budget';

const assistant = {
  role: 'assistant',
  provider: 'test',
  model: 'memory',
  api: 'openai-completions',
  timestamp: 1,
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
const entry = (id: string, message: AgentMessage): SessionEntry => ({
  type: 'message',
  id,
  parentId: null,
  timestamp: '2026-01-01',
  message,
});
const outcome = (name: string, id: string, timestamp = 2) => ({
  role: 'toolResult' as const,
  toolCallId: id,
  toolName: name,
  timestamp,
  isError: false,
  content: [{ type: 'text' as const, text: 'recorded' }],
});
const compact = {
  type: 'compaction' as const,
  id: 'checkpoint',
  parentId: null,
  timestamp: '2026-01-01',
  summary: 'progress',
  firstKeptEntryId: 'checkpoint',
  tokensBefore: 24000,
};

it('recovers parallel edits and writes by their projected references across compaction and escaped pages', async () => {
  const args = {
    path: 'config.ts',
    content: 'start 🌍 ' + '文\n"\\\u0001'.repeat(1500) + ' 🌍 end',
  };
  const edits = { path: 'next.ts', edits: [{ oldText: 'before', newText: 'after'.repeat(1800) }] };
  const decision = {
    ...assistant,
    content: [
      { type: 'toolCall' as const, id: 'write', name: 'write', arguments: args },
      { type: 'toolCall' as const, id: 'edit', name: 'edit', arguments: edits },
    ],
  };
  const write = outcome('write', 'write');
  const edit = outcome('edit', 'edit');
  const messages = [decision, edit, write];
  const projected = prepareRequestHistory(messages, 4096).messages;
  const branch = [...messages.map((message, i) => entry('step' + i, message)), compact];
  const activity = activityCheckpoint(messages);
  for (const [index, result, original] of [
    [0, write, args],
    [1, edit, edits],
  ] as const) {
    const ref = resultRef(result);
    const request = projected[0]!;
    if (request.role !== 'assistant') throw Error('missing decision');
    expect(JSON.stringify(request.content[index])).toContain(ref);
    expect(activity.text).toContain(ref);
    let text = '';
    do {
      const page = recallOutput(branch, { ref, input: true, offset: text.length }, 2048);
      if (!('text' in page)) throw Error('missing input');
      expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(2048);
      expect(page.text.length).toBeGreaterThan(0);
      text += page.text;
      if (page.nextOffset === undefined) break;
      expect(page.nextOffset).toBe(text.length);
    } while (text.length < JSON.stringify(original).length);
    expect(JSON.parse(text)).toEqual(original);
    expect(recallOutput(branch, { ref })).toMatchObject({ text: 'recorded' });
  }
  const listing = recallOutput(branch, { input: true, query: '🌍' });
  const source = JSON.stringify(args);
  const ref = resultRef(write);
  expect(listing).toEqual({
    items: [
      expect.objectContaining({
        ref,
        matchOffset: source.indexOf('🌍'),
        input: true,
        length: source.length,
      }),
    ],
  });
  expect(JSON.stringify(listing)).not.toContain(args.path);
  const match = recallOutput(branch, { ref, input: true, query: '🌍' }, 2048);
  expect(match).toMatchObject({ matched: true, nextMatchOffset: source.lastIndexOf('🌍') });
});

it('keeps only the matching batch on rewind, result duplication and targeted context edits', async () => {
  const request = (path: string) => ({
    ...assistant,
    content: [
      {
        type: 'toolCall' as const,
        name: 'write',
        id: 'reused',
        arguments: { path, content: path },
      },
    ],
  });
  const first = outcome('write', 'reused', 1);
  const second = outcome('write', 'reused', 2);
  const duplicate = outcome('write', 'reused', 3);
  const shared = [entry('initial', request('one')), entry('first', first)];
  let branch = [
    ...shared,
    entry('new', request('two')),
    entry('second', second),
    entry('duplicate', duplicate),
  ];
  const tool = recallOutputTool();
  const read = async (result: typeof first) => {
    const page = await tool.execute(
      'lookup',
      { input: true, ref: resultRef(result) },
      undefined,
      undefined,
      { sessionManager: { getBranch: () => branch.slice() } } as never,
    );
    const block = page.content[0]!;
    if (block.type !== 'text') throw Error('missing input page');
    return JSON.parse(JSON.parse(block.text).text);
  };
  expect(await read(first)).toMatchObject({ path: 'one' });
  expect(await read(second)).toMatchObject({ path: 'two' });
  await expect(read(duplicate)).rejects.toThrow();
  branch.push({
    type: 'context_edit',
    targetId: 'new',
    replacement: null,
    id: 'edit',
    parentId: null,
    timestamp: '2026-01-01',
  });
  await expect(read(second)).rejects.toThrow();
  expect(await read(first)).toMatchObject({ path: 'one' });
  branch = [
    ...shared,
    entry('alternate', request('three')),
    entry('other', structuredClone(second)),
  ];
  expect(await read(second)).toMatchObject({ path: 'three' });
  branch = [
    ...shared,
    entry('unrelated', { role: 'user', content: 'later', timestamp: 8 }),
    entry('other', second),
  ];
  await expect(read(second)).rejects.toThrow();
});

it('recovers recorded child changes by absolute index without inventing omitted arguments or exposing other tools', async () => {
  const code = 'return await tools.write(args)';
  const args = { path: 'x', content: 'test'.repeat(1500) };
  const decision = {
    ...assistant,
    content: [{ type: 'toolCall' as const, id: 'run', name: 'run_code', arguments: { code } }],
  };
  const result = {
    ...outcome('run_code', 'run'),
    nestedCalls: {
      complete: false,
      calls: [
        { id: 'run/1', name: 'mcp_docs', status: 'ok' as const, arguments: { title: 'private' } },
        { id: 'run/2', name: 'write', status: 'ok' as const, arguments: args },
        { id: 'run/3', name: 'edit', status: 'unfinished' as const, argumentsBytes: 15000 },
      ],
    },
  };
  const branch = [entry('call', decision), entry('result', result), compact];
  const ref = resultRef(result);
  expect(recallOutput(branch, { ref, input: true })).toMatchObject({
    text: JSON.stringify({ code }),
  });
  expect(recallOutput(branch, { ref, callOffset: 1 })).toMatchObject({
    calls: [
      { callOffset: 1, inputAvailable: true },
      { callOffset: 2, inputAvailable: false, argumentsBytes: 15000 },
    ],
  });
  for (const callOffset of [0, 2, 3])
    expect(() => recallOutput(branch, { ref, input: true, callOffset })).toThrow();
  const request = { ref, input: true, callOffset: 1, offset: 40 };
  const page = await recallOutputTool().execute('lookup', request, undefined, undefined, {
    sessionManager: { getBranch: () => branch },
    model: { contextWindow: 2048 },
  } as never);
  const stored: Extract<AgentMessage, { role: 'toolResult' }> = JSON.parse(
    JSON.stringify({ ...outcome('recall_output', 'page'), ...page }),
  );
  expect(shortenedResult(stored, 320).details).toMatchObject({ source: request });
  const text = stored.content[0]!;
  if (text.type !== 'text') throw Error('missing page');
  const response = JSON.parse(text.text);
  expect(response.inputTool).toBe('write');
  expect(response.text).toBe(JSON.stringify(args).slice(40, response.nextOffset));
});

it('pages branch activity over program children without exposing commands and records checks before later edits', async () => {
  const program: Extract<AgentMessage, { role: 'toolResult' }> = {
    ...outcome('run_code', 'program'),
    nestedCalls: {
      complete: true,
      calls: [
        {
          id: 'a',
          name: 'command',
          arguments: { command: 'pnpm test --token sensitive' },
          status: 'ok' as const,
        },
        {
          id: 'b',
          name: 'write',
          arguments: { path: 'app.ts', content: 'sensitive' },
          status: 'ok' as const,
        },
      ],
    },
    details: { executionFacts: { a: { command: { exitCode: 0 } } } },
  };
  const branch = [
    entry('a', {
      ...assistant,
      content: [
        { type: 'toolCall', name: 'run_code', id: 'program', arguments: { code: 'sensitive' } },
      ],
    }),
    entry('b', program),
    compact,
  ];
  const tool = recallOutputTool();
  const read = async (request: object) => {
    const page = await tool.execute('id', request, undefined, undefined, {
      sessionManager: { getBranch: () => branch },
    } as never);
    const block = page.content[0];
    if (block?.type !== 'text') throw Error();
    expect(block.text).not.toContain('sensitive');
    return JSON.parse(block.text);
  };
  const page = await read({ history: 'activity', limit: 1 });
  expect(page.items).toMatchObject([{ tool: 'write', callOffset: 1, input: true }]);
  expect((await read({ history: 'activity', before: page.before })).items).toMatchObject([
    { tool: 'command' },
    { tool: 'run_code' },
  ]);
  expect((await read({ history: 'checks' })).items).toMatchObject([
    { kind: 'test', execution: 'exit_zero', fileChangesSince: 1, callOffset: 0 },
  ]);
  expect((await read({ history: 'paths', query: 'app.ts' })).items).toMatchObject([
    { changes: 1, lastChange: { tool: 'write', ref: resultRef(program) } },
  ]);
  expect((await read({ history: 'usage' })).items).toMatchObject([
    { requests: 1, prompt: 10, output: 10, results: 1 },
  ]);
});
