import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { expect, it } from 'vitest';
import {
  recallOutput,
  recallOutputTool,
  resultRef,
} from '../../../../src/core/agent/context/result-history';
import {
  shortenedResult,
  trimOlderResults,
} from '../../../../src/core/agent/context/result-budget';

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

it('leaves the next cursor usable when a small model recovers JSON-escaped multilingual text', () => {
  const source = output(1, ('\n' + String.fromCodePoint(0x1f30d) + '\u0001').repeat(2100));
  const branch = [entry(source)];
  const ref = resultRef(source);
  let recovered = '';
  do {
    const page = recallOutput(branch, { ref, offset: recovered.length }, 4096);
    if (!('text' in page)) throw Error('missing saved text');
    const response = { ...output(2, JSON.stringify(page), 'recall_output') };
    const prepared = trimOlderResults([source, response], 4096);
    expect(prepared[1]).toBe(response);
    expect(Buffer.byteLength(response.content[0]!.text)).toBeLessThanOrEqual(4096);
    recovered += page.text;
    if (!page.nextOffset) break;
    expect(page.nextOffset).toBe(recovered.length);
  } while (recovered.length < source.content[0]!.text.length);
  expect(recovered).toBe(source.content[0]!.text);
});

it('distinguishes an external command log from an incomplete capture without trusting paths in result text', () => {
  const path = 'logs/build.log';
  const complete = { ...output(1, 'preview'), details: { truncated: true, outputPath: path } };
  const incomplete = {
    ...output(2, 'tail'),
    details: { ...complete.details, captureIncomplete: true },
  };
  const unrelated = {
    ...output(3, JSON.stringify({ full_output_path: path }), 'mcp_example'),
    details: incomplete.details,
  };
  const response = recallOutput([entry(complete), entry(incomplete), entry(unrelated)], {});
  if (!response.items) throw Error('missing list');
  expect(response.items[0]).not.toHaveProperty('full_output_path');
  const saved = {
    ...unrelated,
    details: { savedConnectorPath: 'outputs/connector.log', truncated: true },
  };
  expect(recallOutput([entry(saved)], { ref: resultRef(saved) })).toMatchObject({
    full_output_path: 'outputs/connector.log',
    sourceTruncated: true,
  });
  expect(response.items[1]).toMatchObject({
    full_output_path: path,
    captureIncomplete: true,
    sourceTruncated: true,
  });
  expect(response.items[2]).toMatchObject({ full_output_path: path, sourceTruncated: true });
  expect(response.items[2]?.captureIncomplete).toBeUndefined();
});

it('seeks to a literal hit spanning text blocks separated by images without returning a preview', () => {
  const source = {
    ...output(42, ''),
    content: [
      { type: 'text' as const, text: 'large '.repeat(40000) + '\u{1f30d}' },
      { type: 'image' as const, data: 'private', mimeType: 'image/png' },
      { type: 'text' as const, text: '' },
      { type: 'text' as const, text: 'error: missing file' },
    ],
  };
  const branch = [entry(source)];
  const query = '\u{1f30d}\n\nerror';
  const list = recallOutput(branch, { query });
  if (!list.items) throw Error('missing matches');
  expect(list.items).toMatchObject([{ matchOffset: 240000, imagesOmitted: 1 }]);
  const { ref, matchOffset } = list.items[0]!;
  expect(recallOutput(branch, { ref, offset: matchOffset })).toMatchObject({
    text: query + ': missing file',
  });
  expect(recallOutput(branch, { ref, offset: 240002 })).toMatchObject({
    text: '\n\nerror: missing file',
  });
  expect(recallOutput(branch, { ref, offset: list.items[0]!.length })).toMatchObject({ text: '' });
  expect(recallOutput(branch, { query: 'private' })).toMatchObject({ items: [] });
});

it('seeks non-overlapping matches in one saved result without moving the ordinary page cursor', () => {
  const log = {
    ...output(5, ''),
    content: ['first error', 'context', 'skip'.repeat(9000) + 'error', 'context'].map((text) => ({
      type: 'text' as const,
      text,
    })),
  };
  const branch = [entry(log)];
  const ref = resultRef(log);
  const query = 'error\ncontext';
  const first = recallOutput(branch, { ref, query });
  if (!('nextMatchOffset' in first)) throw Error('missing match');
  expect(first).toMatchObject({ offset: 6, matched: true });
  const second = recallOutput(branch, { ref, query, offset: first.nextMatchOffset });
  expect(second).toMatchObject({ offset: first.nextMatchOffset, matched: true, text: query });
  expect(second).not.toHaveProperty('nextMatchOffset');
  expect(recallOutput(branch, { ref, query, offset: first.nextMatchOffset! + 1 })).toMatchObject({
    matched: false,
    text: '',
  });
  expect(recallOutput(branch, { ref, offset: 0 })).toMatchObject({ offset: 0, nextOffset: 16384 });
});

it('keeps the original output reference and resolved match position when a recalled page is shortened again', async () => {
  const source = output(8, 'x'.repeat(19000) + 'match' + 'z'.repeat(24000));
  const ref = resultRef(source);
  const page = await recallOutputTool().execute(
    'page',
    { ref, query: 'match' },
    undefined,
    undefined,
    { sessionManager: { getBranch: () => [entry(source)] } } as never,
  );
  const reply: AgentMessage = JSON.parse(
    JSON.stringify({ ...output(9, '', 'recall_output'), ...page }),
  );
  const [shortened] = trimOlderResults([reply], 2048);
  if (shortened?.role !== 'toolResult') throw Error('missing shortened page');
  const preview = shortened.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
  expect(preview).toContain('ref ' + ref + ' and offset 19000');
  expect(recallOutput([entry(source), entry(reply)], {}).items).toHaveLength(1);
});

it('pages saved program files without treating tool output text or other tool details as file records', () => {
  const files = Array.from({ length: 25 }, (_, i) => ({
    kind: 'envelope',
    tool: 'mcp_demo',
    callId: 'call-' + i,
    path: 'outputs/' + i + '.json',
    bytes: 777,
  }));
  const source = { ...output(7, 'only the count', 'run_code'), details: { savedOutputs: files } };
  const fake = { ...output(8, JSON.stringify(files), 'mcp_demo'), details: source.details };
  const branch = [entry(source), entry(fake)];
  const ref = resultRef(source);
  const index = recallOutput(branch, {});
  expect(index.items?.[0]).not.toHaveProperty('artifactCount');
  expect(index.items?.[1]).toMatchObject({ artifactCount: 25 });
  expect(JSON.stringify(index)).not.toContain('outputs/');
  const first = recallOutput(branch, { ref, artifactOffset: 0 }, 2048);
  if (!('artifacts' in first) || !first.nextArtifactOffset) throw Error('missing artifact page');
  expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThanOrEqual(2048);
  const next = recallOutput(branch, { ref, artifactOffset: first.nextArtifactOffset });
  if (!('artifacts' in next)) throw Error('missing next page');
  expect([...first.artifacts, ...next.artifacts]).toEqual(files);
  expect(() => recallOutput([entry(fake)], { ref, artifactOffset: 0 })).toThrow();
  expect(() => recallOutput(branch, { ref: resultRef(fake), artifactOffset: 0 })).toThrow();
});

it('pages saved child outcomes and links their files without exposing arguments or previews', () => {
  const calls = Array.from({ length: 21 }, (_, i) => ({
    id: 'cmd-' + i,
    name: 'command',
    status: 'ok' as const,
    arguments: { command: 'private' },
  }));
  const source = {
    ...output(9, 'summary', 'run_code'),
    nestedCalls: { calls, complete: false },
    details: {
      previews: { 'cmd-0': 'private' },
      executionFacts: { 'cmd-0': { command: { exitCode: 9, output: 'private' } } },
      savedOutputs: [
        { path: 'out.log', bytes: 999, kind: 'display', tool: 'command', callId: 'cmd-0' },
      ],
    },
  };
  const branch = [entry(source)];
  const ref = resultRef(source);
  const first = recallOutput(branch, { ref, callOffset: 0 });
  if (!('calls' in first)) throw Error('missing call page');
  expect(first).toMatchObject({ callCount: 21, callsComplete: false, nextCallOffset: 20 });
  expect(first.calls[0]).toMatchObject({
    callId: 'cmd-0',
    command: { exitCode: 9 },
    artifactOffset: 0,
  });
  expect(JSON.stringify(first)).not.toContain('private');
  expect(recallOutput(branch, { ref, callOffset: first.nextCallOffset })).toMatchObject({
    calls: [{ callId: 'cmd-20' }],
  });
});

it.each(['callOffset', 'artifactOffset'] as const)(
  'restores a shortened program page by its original %s',
  async (field) => {
    const source = {
      ...output(31, 'done', 'run_code'),
      nestedCalls: {
        complete: true,
        calls: Array.from({ length: 20 }, (_, i) => ({
          id: 'call-' + i,
          name: 'mcp_demo',
          status: 'ok' as const,
        })),
      },
      details: {
        savedOutputs: Array.from({ length: 20 }, (_, i) => ({
          kind: 'envelope',
          tool: 'mcp_demo',
          callId: 'call-' + i,
          path: 'outputs/' + i + '.json',
          bytes: 777,
        })),
      },
    };
    const ref = resultRef(source);
    const branch = [entry(source)];
    const page = await recallOutputTool().execute(
      'program-page',
      { ref, [field]: 2 },
      undefined,
      undefined,
      { sessionManager: { getBranch: () => branch } } as never,
    );
    const response: Extract<AgentMessage, { role: 'toolResult' }> = JSON.parse(
      JSON.stringify({ ...output(32, '', 'recall_output'), ...page }),
    );
    const preview = shortenedResult(response, 256);
    const address = JSON.stringify(preview.content).match(
      /ref ([a-f0-9]{20}) and (callOffset|artifactOffset) (\d+)/,
    );
    if (!address) throw new Error('missing recovery address');
    expect(
      recallOutput(branch, { ref: address[1], [address[2]!]: Number(address[3]) }),
    ).toMatchObject({ ref, [field]: 2 });
  },
);

it('keeps absolute child offsets across byte-limited program pages without exposing arbitrary arguments', () => {
  const calls = Array.from({ length: 35 }, (_, i) => ({
    id: 'p/' + i,
    name: i === 0 ? 'mcp_demo' : 'write',
    status: 'ok' as const,
    arguments: {
      path: i === 0 ? 'private path' : i === 1 ? 'z'.repeat(4000) : 'docs/' + i + 'a'.repeat(300),
      content: 'private payload',
    },
  }));
  const program = { ...output(123, 'done', 'run_code'), nestedCalls: { complete: false, calls } };
  const branch = [entry(program)];
  const ref = resultRef(program);
  const observed: number[] = [];
  let callOffset = 0;
  for (;;) {
    const page = recallOutput(branch, { ref, callOffset }, 2048);
    if (!('calls' in page)) throw Error('missing calls');
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(2048);
    expect(JSON.stringify(page)).not.toContain('private');
    expect(page.complete).toBe(false);
    for (const call of page.calls) {
      observed.push(call.callOffset);
      if (call.callOffset === 1) expect(call.pathOmitted).toBe(true);
    }
    if (page.nextCallOffset === undefined) break;
    expect(page.nextCallOffset).toBeGreaterThan(callOffset);
    callOffset = page.nextCallOffset;
  }
  expect(observed).toEqual(calls.map((_, i) => i));
});

it('finds recorded failures without relying on the saved output text or replaying commands', () => {
  const nonzero = { ...output(1, 'same'), details: { command: { exitCode: 8 } } };
  const timeout = { ...output(2, 'same'), details: { command: { timedOut: true } } };
  const task = {
    ...output(3, 'same', 'task_output'),
    details: { task: { taskId: 'job', kind: 'bash', status: 'failed' } },
  };
  const fake = { ...output(4, 'error exit=9', 'read'), details: nonzero.details };
  const missing = { ...output(5, 'unknown'), isError: true, details: { outcomeUnknown: true } };
  const branch = [nonzero, timeout, task, fake, missing].map(entry);
  const page = recallOutput(branch, { issuesOnly: true });
  expect(page.items).toMatchObject([
    { ref: resultRef(task), issues: ['task_failed'] },
    { ref: resultRef(timeout), issues: ['timed_out'] },
    { ref: resultRef(nonzero), issues: ['nonzero_exit'] },
  ]);
  expect(
    recallOutput(branch, { issuesOnly: true, tool: 'command', query: 'same' }).items,
  ).toHaveLength(2);
  expect(() => recallOutput(branch, { issuesOnly: true, ref: resultRef(task) })).toThrow();
});

it('points from an issue listing to the first failed child even when a program itself succeeded', () => {
  const calls = Array.from({ length: 28 }, (_, i) => ({
    id: 'child-' + i,
    name: 'command',
    arguments: { command: 'private command' },
    status: 'ok' as const,
  }));
  const program = {
    ...output(10, 'private text', 'run_code'),
    nestedCalls: { complete: false, calls },
    details: {
      executionFacts: {
        'child-23': { command: { exitCode: 7 } },
        'child-26': { command: { timedOut: true } },
      },
    },
  };
  const branch = [entry(program)];
  const list = recallOutput(branch, { issuesOnly: true });
  const item = list.items?.[0];
  expect(item).toMatchObject({
    issues: ['incomplete_program', 'nonzero_exit', 'timed_out'],
    childIssues: 2,
    firstCallOffset: 23,
  });
  expect(JSON.stringify(list)).not.toContain('private');
  const page = recallOutput(branch, { ref: item?.ref, callOffset: item?.firstCallOffset });
  if (!('calls' in page)) throw Error('missing program page');
  expect(page.calls[0]).toMatchObject({ callOffset: 23, command: { exitCode: 7 } });
});

it('pages only matching failures under a small byte budget across unrelated appends', () => {
  const branch = Array.from({ length: 75 }, (_, i) =>
    entry({ ...output(i, 'data'), isError: i % 2 === 0 }),
  );
  const refs: string[] = [];
  let before: string | undefined;
  do {
    const page = recallOutput(branch, { issuesOnly: true, before }, 2048);
    if (!page.items) throw Error('missing result list');
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(2048);
    refs.push(...page.items.map((item) => item.ref));
    before = page.before;
    branch.push(entry({ ...output(branch.length, 'later'), isError: true }));
  } while (before);
  expect(refs).toEqual(Array.from({ length: 38 }, (_, i) => resultRef(output(74 - i * 2, 'data'))));
});

it('recovers the exact filtered list after newer failures, compaction and a smaller model window', async () => {
  const branch = Array.from({ length: 52 }, (_, index) =>
    entry({ ...output(index, 'secret prefix ' + index + ' marker'), isError: index % 2 === 0 }),
  );
  const listing = await recallOutputTool().execute(
    'filtered',
    { query: 'marker', tool: 'command', issuesOnly: true },
    undefined,
    undefined,
    { sessionManager: { getBranch: () => branch } } as never,
  );
  const saved: Extract<AgentMessage, { role: 'toolResult' }> = JSON.parse(
    JSON.stringify({ ...output(60, '', 'recall_output'), ...listing }),
  );
  const initial = JSON.parse(listing.content[0]!.type === 'text' ? listing.content[0]!.text : '');
  const preview = shortenedResult(saved, 256);
  const ref = /ref ([a-f0-9]{20})/.exec(JSON.stringify(preview.content))?.[1];
  expect(ref).toBe(resultRef(saved));
  expect(JSON.stringify(saved.details)).not.toContain('marker');
  branch.push(
    entry(saved),
    {
      type: 'compaction',
      id: 'cut',
      parentId: null,
      timestamp: '2026-01-02',
      summary: 'later',
      tokensBefore: 8192,
      firstKeptEntryId: 'entry',
    },
    entry({ ...output(61, 'new marker'), isError: true }),
  );
  let offset = 0;
  let restored = '';
  for (;;) {
    const page = recallOutput(branch, { ref, offset }, 2048);
    if (!('text' in page)) throw Error('missing list page');
    expect(page).toMatchObject({ indexPage: true, offset });
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(2048);
    restored += page.text;
    if (page.nextOffset === undefined) break;
    expect(page.nextOffset).toBeGreaterThan(offset);
    offset = page.nextOffset;
  }
  expect(offset).toBeGreaterThan(0);
  expect(JSON.parse(restored)).toEqual(initial);
  const older = recallOutput(branch, {
    before: initial.before,
    query: 'marker',
    issuesOnly: true,
    tool: 'command',
  });
  expect(older.items?.map((item) => item.timestamp)).toEqual([10, 8, 6, 4, 2, 0]);
  expect(recallOutput(branch, { tool: 'recall_output' }).items).toEqual([]);
});

it('keeps recovered list pages anchored at the original saved index and scoped to the active branch', async () => {
  const original = [entry(output(1, 'private'))];
  const call = async (branch: SessionEntry[], request: object, stamp: number) => {
    const page = await recallOutputTool().execute(String(stamp), request, undefined, undefined, {
      sessionManager: { getBranch: () => branch },
    } as never);
    const message: Extract<AgentMessage, { role: 'toolResult' }> = JSON.parse(
      JSON.stringify({ ...output(stamp, '', 'recall_output'), ...page }),
    );
    return message;
  };
  const saved = await call(original, {}, 2);
  const ref = resultRef(saved);
  const branch = [...original, entry(saved)];
  const replay = await call(branch, { ref }, 3);
  expect(JSON.stringify(shortenedResult(replay, 256).content)).toContain(ref);
  expect(() => recallOutput(original, { ref })).toThrow();
  expect(() => recallOutput([...branch, entry(replay)], { ref: resultRef(replay) })).toThrow();
  expect(() => recallOutput([entry({ ...saved, isError: true })], { ref })).toThrow();
});

it('follows sparse child failures across byte-limited pages using absolute offsets and original artifacts', () => {
  const calls = Array.from({ length: 165 }, (_, i) => ({
    id: 'program/' + i,
    name: i % 5 === 0 ? 'edit' : 'command',
    arguments: { path: 'a'.repeat(320) + i },
    status: i % 5 === 0 ? ('error' as const) : ('ok' as const),
  }));
  const message = {
    ...output(87, 'done', 'run_code'),
    nestedCalls: { complete: true, calls },
    details: {
      executionFacts: { 'program/83': { command: { exitCode: 12 } } },
      savedOutputs: [
        { kind: 'envelope', tool: 'command', callId: 'program/83', path: 'out.json', bytes: 210 },
      ],
    },
  };
  const branch = [entry(message)];
  const ref = resultRef(message);
  const index = recallOutput(branch, { issuesOnly: true }).items?.[0];
  expect(index?.childIssues).toBe(34);
  const found: number[] = [];
  let callOffset = 0;
  for (;;) {
    const page = recallOutput(branch, { ref, callOffset, issuesOnly: true }, 2048);
    if (!('calls' in page)) throw Error('missing child page');
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(2048);
    expect(page.calls[0]?.callOffset).toBe(callOffset);
    for (const call of page.calls) {
      found.push(call.callOffset);
      if (call.callOffset === 83)
        expect(call).toMatchObject({
          artifactOffset: 0,
          issue: 'nonzero_exit',
          command: { exitCode: 12 },
        });
    }
    if (page.nextCallOffset === undefined) break;
    expect(page.nextCallOffset).toBeGreaterThan(callOffset);
    callOffset = page.nextCallOffset;
  }
  expect(found).toEqual(calls.flatMap((_, i) => (i % 5 === 0 || i === 83 ? [i] : [])));
  expect(recallOutput(branch, { ref, callOffset: 161, issuesOnly: true })).toMatchObject({
    calls: [],
    complete: true,
  });
});

it('keeps the issue filter when a shortened program page is retrieved after compaction', async () => {
  const message = {
    ...output(91, 'done', 'run_code'),
    nestedCalls: {
      complete: false,
      calls: [
        { id: 'a', name: 'command', arguments: {}, status: 'ok' as const },
        { id: 'b', name: 'edit', arguments: {}, status: 'unfinished' as const },
        { id: 'c', name: 'task_output', arguments: {}, status: 'ok' as const },
      ],
    },
    details: {
      executionFacts: { c: { task: { taskId: 'job', status: 'stopped', kind: 'bash' } } },
    },
  };
  const branch = [entry(message)];
  const ref = resultRef(message);
  const response = await recallOutputTool().execute(
    'failed',
    { ref, callOffset: 0, issuesOnly: true },
    undefined,
    undefined,
    { sessionManager: { getBranch: () => branch } } as never,
  );
  const stored: Extract<AgentMessage, { role: 'toolResult' }> = JSON.parse(
    JSON.stringify({ ...output(92, '', 'recall_output'), ...response }),
  );
  expect(shortenedResult(stored, 256).details).toMatchObject({
    source: { ref, callOffset: 0, issuesOnly: true },
  });
  expect(JSON.stringify(shortenedResult(stored, 256).content)).toContain('issuesOnly true');
  const page = recallOutput(branch, { ref, callOffset: 0, issuesOnly: true });
  expect(page).toMatchObject({
    complete: false,
    calls: [
      { callOffset: 1, status: 'unfinished' },
      { callOffset: 2, issue: 'task_stopped' },
    ],
  });
});

it('keeps lookup and list cursors on the live branch through appends, forks and rewind', async () => {
  const tool = recallOutputTool();
  const shared = entry(output(1, 'common'));
  const original = output(2, 'old branch');
  const alternate = output(3, 'new branch');
  let branch = [shared, entry(original)];
  const read = async (request: { ref?: string; before?: string }) => {
    const page = await tool.execute('page', request, undefined, undefined, {
      sessionManager: { getBranch: () => branch.slice() },
    } as never);
    const content = page.content[0]!;
    if (content.type !== 'text') throw Error('missing page');
    return JSON.parse(content.text);
  };
  const ref = resultRef(original);
  expect(await read({ ref })).toMatchObject({ text: 'old branch' });
  branch.push(entry(output(4, 'later')));
  expect(await read({ before: ref })).toMatchObject({ items: [{ timestamp: 1 }] });
  branch = [shared, entry(alternate), entry(output(5, 'new tail'))];
  await expect(read({ ref })).rejects.toThrow();
  await expect(read({ before: ref })).rejects.toThrow();
  expect(await read({ ref: resultRef(alternate) })).toMatchObject({ text: 'new branch' });
  branch = [shared];
  await expect(read({ ref: resultRef(alternate) })).rejects.toThrow();
  expect(await read({})).toMatchObject({ items: [{ timestamp: 1 }] });
});

it('navigates disjoint compaction ranges by ref and keeps summaries separate from retained evidence', async () => {
  const result = (id: string, time: number) => ({ ...entry(output(time, id)), id });
  const checkpoint = (id: string, firstKeptEntryId: string) => ({
    type: 'compaction' as const,
    id,
    firstKeptEntryId,
    timestamp: '2026-01-01',
    summary: 'private ' + id,
    tokensBefore: 9000,
    parentId: null,
  });
  const branch = [
    result('first', 1),
    result('second', 2),
    checkpoint('a', 'second'),
    result('third', 3),
    checkpoint('b', 'b'),
    result('fourth', 4),
  ];
  const tool = recallOutputTool();
  const read = async (request: object) => {
    const response = await tool.execute('read', request, undefined, undefined, {
      sessionManager: { getBranch: () => branch },
    } as never);
    return JSON.parse((response.content[0] as { text: string }).text);
  };
  const latest = await read({ history: 'checkpoints', limit: 1 });
  expect(JSON.stringify(latest)).not.toContain('private');
  expect(latest.items).toMatchObject([{ covered: { results: 2 }, retainedEntries: 0 }]);
  const ref = latest.items[0].ref;
  expect(await read({ ref })).toMatchObject({ text: 'private b' });
  expect(
    (await read({ history: 'activity', ref })).items.map((x: { timestamp: number }) => x.timestamp),
  ).toEqual([3, 2]);
  const prior = await read({ history: 'checkpoints', before: latest.before });
  expect(prior.items).toMatchObject([{ covered: { results: 1 }, retainedEntries: 1 }]);
  branch.splice(4, 1);
  await expect(read({ history: 'activity', ref })).rejects.toThrow();
});
