import { expect, it } from 'vitest';
import { comparisonPage } from '../../../../src/core/agent/context/comparison/page';
import { changedRanges } from '../../../../src/core/agent/context/comparison/ranges';

it('can reconstruct the complete new output from sparse changed ranges', () => {
  const words = ['', 'one\n', 'two\n', 'same\r\n', '🍊\n', 'one\nsame\r\n', 'two\none\n', 'last'];
  const variants = words.flatMap((a) => words.map((b) => a + b));
  for (const before of variants) {
    for (const after of variants) {
      let restored = '';
      let start = 0;
      for (const change of changedRanges(before, after)) {
        restored += before.slice(start, change.before.offset);
        restored += after.slice(change.after.offset, change.after.end);
        start = change.before.end;
      }
      restored += before.slice(start);
      expect(restored).toBe(after);
    }
  }
});

const source = (text: string) => ({ text, tool: 'command', ref: 'a', isError: false });
it('compares nested object members by pointer and keeps missing separate from null', () => {
  const a = source('{"data":{"a/b":1,"missing":null,"__proto__":1}}');
  const b = source('{"data":{"a/b":2,"__proto__":1,"other":false}}');
  const first = comparisonPage(a, b, { view: 'keys', pointer: '/data', limit: 1 }, 4096);
  const page = JSON.parse(first.content[0]!.text);
  expect(page.changes).toMatchObject([{ pointer: '/data/a~1b', change: 'changed' }]);
  const rows = comparisonPage(
    a,
    b,
    { view: 'keys', pointer: '/data', offset: page.nextOffset },
    4096,
  );
  expect(JSON.parse(rows.content[0]!.text).changes).toMatchObject([
    { pointer: '/data/other', change: 'added', after: { value: false } },
    { pointer: '/data/missing', change: 'removed', before: { kind: 'null' } },
  ]);
});

it('counts recurring diagnostics while retaining source offsets for new failures', () => {
  const a = source('error: missing\nerror: missing\n');
  const b = source('error: missing\nFAIL new suite\n');
  const page = comparisonPage(a, b, { view: 'diagnostics' }, 4096);
  const changes = JSON.parse(page.content[0]!.text).changes;
  expect(changes).toMatchObject([
    { change: 'decreased', before: { count: 2 }, after: { count: 1 } },
    { change: 'added', after: { count: 1, offset: b.text.indexOf('FAIL') } },
  ]);
});
