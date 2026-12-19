import { it, expect } from 'vitest';
import { renderSearchPage } from '../../../../src/core/agent/sandbox/search-pages';
import { inspectFile } from '../../../../src/core/agent/sandbox/file-inspection';

it('pages grouped grep matches by raw hit count and merges overlapping windows', () => {
  const matches = Array.from({ length: 35 }, (_, i) => ({
    path: 'file',
    line: i + 2,
    text: '读'.repeat(100),
    context: [
      { line: i + 1, text: '读'.repeat(100) },
      { line: i + 3, text: '读'.repeat(100) },
    ],
  }));
  const lines: number[] = [];
  while (lines.length < matches.length) {
    const offset = lines.length;
    const page = renderSearchPage(
      'grep',
      { matches: matches.slice(offset) },
      '/p',
      { offset, context: 1 },
      8192,
    );
    expect(Buffer.byteLength(page)).toBeLessThanOrEqual(4096);
    const { count, files, next } = JSON.parse(page);
    expect(files[0].regions).toHaveLength(1);
    expect(files[0].regions[0].lines).toHaveLength(count + 2);
    lines.push(...files[0].regions[0].hits);
    if (!next) break;
    expect(next.offset).toBe(lines.length);
  }
  expect(lines).toEqual(matches.map((row) => row.line));
});

it('reads disjoint ranges exactly once across Unicode continuations', () => {
  const source = ['a', '🍊'.repeat(3000), 'c', 'd', 'e'];
  const bytes = Buffer.from(source.join('\n'));
  const parts = [];
  let offset = 0;
  for (;;) {
    const page = inspectFile('f', bytes, { view: 'ranges', query: '5,2-3,3', offset }, 4096);
    const value = JSON.parse(page.content[0]!.text);
    for (const row of value.rows) parts.push(row.text);
    if (!value.nextOffset) break;
    expect(value.nextOffset).toBeGreaterThan(offset);
    offset = value.nextOffset;
  }
  expect(parts.join('')).toBe(source[1] + '\nc\ne');
});

it('keeps ranked passage and recurring log offsets in the original source', () => {
  const text =
    'filler line\n'.repeat(1000) + '12:23:45 connectionRetry 18ms\n12:23:46 connectionRetry 89ms\n';
  const inspect = (view: 'passages' | 'patterns') =>
    JSON.parse(
      inspectFile('log', Buffer.from(text), { view, query: 'connectionRetry' }, 8192).content[0]!
        .text,
    );
  const passage = inspect('passages').rows[0];
  expect(passage.offset).toBe(text.indexOf('connectionRetry'));
  expect(text.slice(passage.excerptOffset)).toMatch(passage.excerpt);
  expect(inspect('patterns').rows[0]).toMatchObject({ count: 2, firstLine: 1001, lastLine: 1002 });
});
