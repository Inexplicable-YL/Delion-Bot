import { stripVTControlCharacters } from 'node:util';
import { diagnostics } from '../inspection/diagnostics';
import { includesQuery } from '../inspection/page';
import { logPattern } from '../inspection/patterns';
import { shortLabel, sourceLines } from '../text-navigation';

interface Observation {
  line: number;
  offset: number;
  text: string;
  severity?: string;
  code?: string;
}
interface Occurrences {
  count: number;
  first: Observation;
  lastOffset: number;
}

function* patterns(text: string, query?: string) {
  for (const row of sourceLines(text)) {
    const body = stripVTControlCharacters(row.body).trim();
    if (!body || !includesQuery(query, body)) continue;
    yield { offset: row.start, line: row.number, text: body };
  }
}

function occurrences(text: string, issues: boolean, query?: string) {
  const groups = new Map<string, Occurrences>();
  const rows: Iterable<Observation> = issues ? diagnostics(text, query) : patterns(text, query);
  for (const item of rows) {
    const key = issues ? item.text : logPattern(item.text);
    const entry = groups.get(key);
    if (entry) {
      entry.count++;
      entry.lastOffset = item.offset;
      continue;
    }
    if (groups.size >= 32768)
      throw new Error('Too many distinct patterns. Narrow the query or compare lines.');
    groups.set(key, { first: item, count: 1, lastOffset: item.offset });
  }
  return groups;
}

function sample(item: Occurrences | undefined) {
  if (!item) return { count: 0 };
  return {
    count: item.count,
    line: item.first.line,
    offset: item.first.offset,
    lastOffset: item.lastOffset,
    text: shortLabel(item.first.text, 224),
  };
}

export function* compareCounts(left: string, right: string, issues: boolean, query?: string) {
  const earlier = occurrences(left, issues, query);
  const current = occurrences(right, issues, query);
  for (const [key, next] of current) {
    const old = earlier.get(key);
    earlier.delete(key);
    if (old?.count === next.count) continue;
    yield {
      change: !old ? 'added' : next.count > old.count ? 'increased' : 'decreased',
      severity: next.first.severity,
      code: next.first.code,
      before: sample(old),
      after: sample(next),
    };
  }
  for (const entry of earlier.values()) {
    yield {
      change: 'removed',
      severity: entry.first.severity,
      code: entry.first.code,
      before: sample(entry),
      after: sample(undefined),
    };
  }
}
