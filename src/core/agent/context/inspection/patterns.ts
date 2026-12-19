import { stripVTControlCharacters } from 'node:util';
import { checkedOffset, encodedSize, shortLabel, sourceLines } from '../text-navigation';
import { includesQuery, type PageOptions } from './page';

interface Pattern {
  count: number;
  firstLine: number;
  lastLine: number;
  offset: number;
  lastOffset: number;
  sample: string;
}

export function logPattern(body: string) {
  return body
    .replace(
      /^\s*\[?(?:\d{4}[-/]\d\d[-/]\d\d[T ])?\d\d:\d\d:\d\d(?:[.,]\d+)?(?:Z|[+-]\d\d:?\d\d)?\]?\s*/,
      '',
    )
    .replace(/\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi, '<uuid>')
    .replace(/\b0x[0-9a-f]{6,}\b/gi, '<address>')
    .replace(/\b\d+(?:\.\d+)?(?:ms|us|ns|s|sec|seconds)\b/gi, '<duration>')
    .replace(/\b(request[_-]?id|trace[_-]?id|pid|tid)[=: ]+[\w.-]+/gi, '$1=<id>')
    .replace(/\s+/g, ' ')
    .trim();
}

function lineAt(text: string, offset: number) {
  let line = 1;
  for (let i = 0; i < offset; i++) if (text[i] === '\n') line++;
  return line;
}

export function patternPage(text: string, options: PageOptions) {
  const { offset, limit, query, budget } = options;
  checkedOffset(text, offset);
  if (offset && offset < text.length && text[offset - 1] !== '\n')
    throw new Error('Use a line boundary for patterns.');
  const groups = new Map<string, Pattern>();
  let nextOffset: number | undefined;
  let lines = 0;
  let matched = 0;
  for (const line of sourceLines(text, offset, lineAt(text, offset))) {
    const body = stripVTControlCharacters(line.body).trim();
    if (!body || !includesQuery(query, body)) {
      lines++;
      continue;
    }
    const key = logPattern(body);
    let group = groups.get(key);
    if (!group) {
      if (groups.size >= 4096) {
        nextOffset = line.start;
        break;
      }
      group = {
        count: 0,
        firstLine: line.number,
        lastLine: line.number,
        offset: line.start,
        lastOffset: line.start,
        sample: shortLabel(body, Math.min(320, Math.floor(budget / 3))),
      };
      groups.set(key, group);
    }
    lines++;
    matched++;
    group.count++;
    group.lastLine = line.number;
    group.lastOffset = line.start;
  }
  const rows = [];
  let remaining = budget - 256;
  for (const item of [...groups.values()].sort(
    (a, b) => b.count - a.count || b.lastLine - a.lastLine,
  )) {
    const cost = encodedSize(item) + 1;
    if (rows.length === limit || cost > remaining) break;
    remaining -= cost;
    rows.push(item);
  }
  return {
    lines,
    matched,
    groups: groups.size,
    rows,
    ...(groups.size > rows.length && { omittedGroups: groups.size - rows.length }),
    ...(nextOffset !== undefined && { nextOffset }),
    hint: 'Top patterns in this scan. Timestamps, durations and identifiers normalized. Read original lines to verify.',
  };
}
