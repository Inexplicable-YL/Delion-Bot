import { rankDocuments, type SearchDocument } from '../retrieval/ranking';
import { passage } from '../retrieval/passages';
import { encodedSize, shortLabel } from '../text-navigation';
import type { PageOptions } from './page';

interface Region {
  start: number;
  line: number;
  heading?: string;
}

function chunkBoundary(text: string, start: number) {
  const max = start + 1536;
  if (max >= text.length) return text.length;
  const fragment = text.slice(start, max);
  const paragraph = start + fragment.lastIndexOf('\n\n');
  if (paragraph >= start + 640) return paragraph + 2;
  const line = start + fragment.lastIndexOf('\n');
  if (line >= start + 640) return line + 1;
  const space = start + fragment.lastIndexOf(' ');
  if (space >= start + 1024) return space + 1;
  if (/[\ud800-\udbff]/.test(text[max - 1]!)) return max - 1;
  return max;
}

function* regions(text: string): Generator<SearchDocument<Region>> {
  let start = 0;
  let line = 1;
  let heading: string | undefined;
  while (start < text.length) {
    const end = chunkBoundary(text, start);
    const block = text.slice(start, end);
    const value = { start, line, heading };
    if (block.trim()) yield { text: block, value };
    for (const match of block.matchAll(/^#{1,6}[ \t]+([^\n]{1,192})/gm))
      heading = shortLabel(match[1]!.trim(), 96);
    let next = block.indexOf('\n');
    while (next !== -1) {
      line++;
      next = block.indexOf('\n', next + 1);
    }
    start = end;
  }
}

function sourceLocation(item: SearchDocument<Region>, at: number) {
  const { text, value } = item;
  let line = value.line;
  let heading = value.heading;
  const prefix = text.slice(0, at);
  for (const match of prefix.matchAll(/^#{1,6}[ \t]+([^\n]{1,192})/gm))
    heading = shortLabel(match[1]!.trim(), 96);
  for (let i = 0; i < at; i++) if (text[i] === '\n') line++;
  return { line, ...(heading && { heading }) };
}

export function passagePage(text: string, options: PageOptions) {
  const { query, offset, limit, budget } = options;
  if (!query) throw new Error('Provide a query for passage ranking.');
  const matches = rankDocuments(regions(text), query);
  const rows = [];
  let remaining = budget - 128;
  for (const match of matches.slice(offset, offset + limit)) {
    const allowance = Math.min(768, remaining - 288);
    if (allowance < 128) break;
    const snippet = passage(match, allowance);
    const row = {
      ...sourceLocation(match, snippet.offset),
      ...snippet,
      offset: match.value.start + snippet.offset,
      excerptOffset: match.value.start + snippet.excerptOffset,
    };
    const cost = encodedSize(row) + 1;
    if (cost > remaining) break;
    remaining -= cost;
    rows.push(row);
  }
  const next = offset + rows.length;
  return { rows, total: matches.length, ...(next < matches.length && { nextOffset: next }) };
}
