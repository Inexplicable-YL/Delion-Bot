import { excerpt, shortLabel, sourceLines } from '../text-navigation';
import { collectPage, includesQuery, type PageOptions } from './page';

interface Fence {
  line: number;
  offset: number;
  info: string;
  start: number;
  end: number;
  lines: number;
  closed: boolean;
}

function* fences(text: string) {
  let open: { marker: string; entry: Fence } | undefined;
  for (const row of sourceLines(text)) {
    if (open) {
      const trimmed = row.body.trimEnd();
      if (trimmed.trimStart().startsWith(open.marker) && /^ {0,3}(?:\x60+|~+)$/.test(trimmed)) {
        yield { ...open.entry, closed: true, end: row.start };
        open = undefined;
      } else open.entry.lines++;
      continue;
    }
    const header = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(row.body);
    if (!header) continue;
    open = {
      marker: header[1]!,
      entry: {
        line: row.number,
        offset: row.start,
        info: shortLabel(header[2]!.trim(), 160),
        start: row.end,
        end: text.length,
        lines: 0,
        closed: false,
      },
    };
  }
  if (open) yield open.entry;
}

export function fencePage(text: string, options: PageOptions) {
  function* rows() {
    for (const item of fences(text)) {
      if (item.offset < options.offset) continue;
      const body = text.slice(item.start, item.end);
      if (!includesQuery(options.query, item.info, body)) continue;
      const first = body.trimStart().split('\n', 1)[0] ?? '';
      yield { position: item.offset, value: { ...item, preview: shortLabel(first, 240) } };
    }
  }
  return collectPage(rows(), options);
}

export function codeBlock(text: string, line: number, offset: number | undefined, budget: number) {
  for (const entry of fences(text)) {
    if (entry.line !== line) continue;
    const start = offset ?? entry.start;
    if (start < entry.start || start > entry.end) throw new Error('Offset outside code block.');
    return {
      line,
      info: entry.info,
      closed: entry.closed,
      ...excerpt(text, start, entry.end, budget - 256),
    };
  }
  throw new Error('Select an opening line from fences.');
}
