import { describe, expect, it } from 'vitest';
import {
  findMatches,
  replacementOf,
  resolveFind,
  type FindSearch,
} from '../../../../../src/modules/document/view/find/find';

const search = (query: string, options: Partial<FindSearch> = {}): FindSearch => ({
  query,
  caseSensitive: false,
  wholeWord: false,
  regexp: false,
  ...options,
});

describe('findMatches', () => {
  const text = 'Foo foo food (foo)';

  it('honours case, whole word and literal special characters', () => {
    expect(findMatches(text, search('foo'), null)).toHaveLength(4);
    expect(findMatches(text, search('foo', { caseSensitive: true }), null)).toHaveLength(3);
    expect(findMatches(text, search('foo', { wholeWord: true }), null)).toEqual([
      { from: 0, to: 3 },
      { from: 4, to: 7 },
      { from: 14, to: 17 },
    ]);
    expect(findMatches(text, search('(foo)'), null)).toEqual([{ from: 13, to: 18 }]);
  });

  it('limits matches to the scope and reports invalid expressions', () => {
    expect(findMatches(text, search('foo'), { from: 4, to: 12 })).toEqual([
      { from: 4, to: 7 },
      { from: 8, to: 11 },
    ]);
    expect(findMatches(text, search('(', { regexp: true }), null)).toBeNull();
    expect(findMatches(text, search('x*', { regexp: true }), null)).toEqual([]);
  });
});

describe('replacementOf', () => {
  it('expands regular expression groups', () => {
    const text = 'key = value';
    const regexp = search('(\\w+) = (\\w+)', { regexp: true });
    const [match] = findMatches(text, regexp, null)!;
    expect(replacementOf(text, match!, regexp, '$2: $1$$', false)).toBe('value: key$');
  });

  it('preserves the case of the matched text', () => {
    const text = 'Foo FOO foo';
    const matches = findMatches(text, search('foo'), null)!;
    expect(matches.map((match) => replacementOf(text, match, search('foo'), 'bar', true))).toEqual([
      'Bar',
      'BAR',
      'bar',
    ]);
  });
});

describe('resolveFind', () => {
  it('picks the first match at or after the position and wraps around', () => {
    const session = { focus: 0, position: 5, reveal: 1, scope: null };
    expect(resolveFind(session, search('a'), 'a a a')?.current).toBe(0);
    expect(resolveFind({ ...session, position: 2 }, search('a'), 'a a a')?.current).toBe(1);
    expect(resolveFind({ ...session, position: null }, search('a'), 'a a a')?.current).toBe(-1);
  });
});
