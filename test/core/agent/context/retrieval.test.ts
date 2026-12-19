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
