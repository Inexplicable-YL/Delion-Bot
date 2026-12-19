import { expect, it } from 'vitest';
import { navigateTurns } from '../../../../src/core/agent/context/retrieval/turns';
import { rankedOutputs } from '../../../../src/core/agent/context/retrieval/outputs';
import { focusedExcerpt } from '../../../../src/core/agent/context/retrieval/focus';

const turns = [
  {
    turnId: 'a',
    user: 'How do we sync?',
    reply: 'Use syncProjectFile for the report.',
    at: '1',
    status: 'completed' as const,
  },
  { turnId: 'b', user: 'A file?', reply: 'check the docs', at: '2', status: 'completed' as const },
  { turnId: 'c', user: '定位目录', reply: null, at: '3', status: 'running' as const },
];

it('ranks compound identifiers and retrieves exact sections with stable offsets', () => {
  const page = navigateTurns(turns, { mode: 'ranked', query: 'project file', turns: 1 }, 2048);
  if (!('results' in page)) throw Error();
  expect(page.results).toMatchObject([{ turnId: 'a', section: 'reply', offset: 8 }]);
  expect(
    navigateTurns(turns, { mode: 'ranked', query: 'project file', before: page.before }, 2048),
  ).toMatchObject({ results: [{ turnId: 'b' }] });
  expect(navigateTurns(turns, { mode: 'ranked', query: '目录' }, 2048)).toMatchObject({
    results: [{ turnId: 'c', offset: 2 }],
  });
  expect(navigateTurns(turns, { mode: 'nearby', turnId: 'b' }, 2048)).toMatchObject({
    items: [{ turnId: 'a' }, { turnId: 'b' }, { turnId: 'c' }],
  });
});

it('keeps the matching passage and unmodified addresses in an escaped output budget', () => {
  const text = '😀'.repeat(1000) + 'targetMethod\n' + 'x'.repeat(2000);
  const message = {
    role: 'toolResult' as const,
    toolCallId: 'abc',
    timestamp: 1,
    toolName: 'read',
    content: [{ type: 'text' as const, text }],
    isError: false,
  };
  const page = rankedOutputs([{ message, id: 'abc' }], { query: 'method' }, 4096);
  const body = page.content[0]!.text;
  expect(Buffer.byteLength(body)).toBeLessThanOrEqual(2048);
  const result = JSON.parse(body).results[0];
  expect(text.slice(result.excerptOffset, result.excerptOffset + result.excerpt.length)).toBe(
    result.excerpt,
  );
  expect(result.excerpt).toContain('targetMethod');
  const focused = focusedExcerpt(text, 'targetMethod', 768);
  expect(focused).toContain('targetMethod');
  expect(Buffer.byteLength(focused)).toBeLessThanOrEqual(768);
});

it('continues through older bounded windows even after more tool results arrive', () => {
  const message = (id: string, text: string) => ({
    id,
    message: {
      role: 'toolResult' as const,
      toolName: 'read',
      toolCallId: id,
      timestamp: 0,
      content: [{ type: 'text' as const, text }],
      isError: false,
    },
  });
  const source = Array.from({ length: 1030 }, (_, index) =>
    message(String(index), index === 1029 ? 'older source' : 'repeated source'),
  );
  const page = JSON.parse(rankedOutputs(source, { query: 'source' }, 4096).content[0]!.text);
  expect(page.results).toMatchObject([{ ref: '0', occurrences: 1024 }]);
  expect(page.olderAvailable).toBe(true);
  const next = JSON.parse(
    rankedOutputs(
      [message('new', 'source'), ...source],
      { query: 'source', before: page.before },
      4096,
    ).content[0]!.text,
  );
  expect(next.scanned).toBe(6);
  expect(next.results.some((row: { ref: string }) => row.ref === '1029')).toBe(true);
  expect(() => rankedOutputs(source, { query: 'different', before: page.before }, 4096)).toThrow();
});

it('pages user references by last mention across turns without mixing identical file and session names', () => {
  const input = [
    { ...turns[0]!, files: ['one', 'repeat'] },
    { ...turns[1]!, files: ['repeat'], sessions: ['repeat'] },
  ];
  const page = navigateTurns(input, { mode: 'references', turns: 1 }, 2048);
  if (!('unique' in page)) throw new Error();
  expect(page.unique).toBe(3);
  expect(page.items[0]?.references).toMatchObject([
    { kind: 'files', mentions: 2 },
    { kind: 'sessions', mentions: 1 },
  ]);
  expect(navigateTurns(input, { mode: 'references', before: page.before }, 2048)).toMatchObject({
    items: [{ references: [{ name: 'one' }] }],
  });
});
