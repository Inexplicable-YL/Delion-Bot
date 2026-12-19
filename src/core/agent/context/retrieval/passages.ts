import { fitTextPage } from '../result-text';
import { encodedSize, tailOffset } from '../text-navigation';
import type { Ranked } from './ranking';

function safeEnd(text: string, end: number) {
  if (
    end < text.length &&
    /[\ud800-\udbff]/.test(text.charAt(end - 1)) &&
    /[\udc00-\udfff]/.test(text.charAt(end))
  )
    return end - 1;
  return end;
}

export function passage<T>(item: Ranked<T>, budget: number) {
  const { text, start, end, matched, exact } = item;
  const from = safeEnd(text, start);
  const leading = Math.max(0, Math.floor(budget / 4));
  const left = tailOffset(text, from, leading);
  const line = text.lastIndexOf('\n', Math.max(0, from - 1)) + 1;
  const offset = line > left && line <= from ? line : left;
  const preview = fitTextPage(text.slice(offset), Math.min(1024, budget), budget);
  return {
    offset: from,
    excerptOffset: offset,
    excerpt: preview,
    exact,
    matchedTerms: matched.length,
    ...(end > offset + preview.length && { matchTruncated: true }),
  };
}

export function rankedPage<T>(
  matches: readonly Ranked<T>[],
  before: string | undefined,
  limit: number,
  budget: number,
  identity: (value: T) => string,
  metadata: (value: T) => object,
) {
  let start = 0;
  if (before) {
    const index = matches.findIndex((item) => identity(item.value) === before);
    if (index < 0)
      throw new Error('Search cursor no longer matches. Restart with the same query and filters.');
    start = index + 1;
  }
  const results = [];
  let remaining = budget - 160;
  for (let index = start; index < matches.length && results.length < limit; index++) {
    const item = matches[index]!;
    const header = metadata(item.value);
    const allowance = Math.min(768, remaining - encodedSize(header) - 192);
    if (allowance < 128) break;
    const result = { ...header, ...passage(item, allowance) };
    const cost = encodedSize(result) + 1;
    if (cost > remaining) break;
    results.push(result);
    remaining -= cost;
  }
  const next = start + results.length;
  if (next < matches.length && !results.length)
    throw new Error('Search metadata exceeds this model budget.');
  return {
    results,
    total: matches.length,
    ...(next < matches.length && { before: identity(matches[next - 1]!.value) }),
  };
}
