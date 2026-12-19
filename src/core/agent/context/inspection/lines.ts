import { selectedLines } from './ranges';
import { checkedOffset, encodedSize, excerpt, sourceLines, tailOffset } from '../text-navigation';
import { fitTextPage } from '../result-text';
import type { PageOptions } from './page';

export function linePage(
  text: string,
  options: PageOptions,
  line: number | undefined,
  ranges?: string,
) {
  const { offset, budget, limit } = options;
  checkedOffset(text, offset);
  const selected = ranges ? selectedLines(ranges) : undefined;
  let last = 0;
  const rows = [];
  let remaining = budget - 96;
  for (const current of sourceLines(text)) {
    last = current.number;
    if (selected && current.number > selected.last) break;
    if (selected && !selected.includes(current.number)) continue;
    if (current.end <= offset || (line && current.number < line)) continue;
    const start = Math.max(offset, current.start);
    if (rows.length === limit || (rows.length && remaining < 192))
      return { rows, nextOffset: start };
    const body = text.slice(start, current.end);
    const part = fitTextPage(body, 4096, remaining - 128);
    const next = start + part.length;
    const row = {
      line: current.number,
      offset: start,
      text: part,
      ...(start > current.start && { continued: true }),
      ...(next < current.end && { partial: true }),
    };
    remaining -= encodedSize(row) + 1;
    rows.push(row);
    if (next < current.end) return { rows, nextOffset: next };
  }
  return { rows, ...(selected && selected.last > last && { endOfFile: last }) };
}

export function tailPage(text: string, end: number, budget: number) {
  let start = tailOffset(text, end, budget - 96);
  if (start && text[start - 1] !== '\n') {
    const newline = text.indexOf('\n', start);
    if (newline >= start && newline < start + (end - start) / 3) start = newline + 1;
  }
  return {
    offset: start,
    end,
    text: text.slice(start, end),
    ...(start > 0 && { nextOffset: start }),
  };
}

export function aroundOffset(text: string, at: number, budget: number) {
  checkedOffset(text, at);
  const start = tailOffset(text, at, Math.floor((budget - 192) / 3));
  let line = 1;
  let rowStart = 0;
  while (rowStart < at) {
    const newline = text.indexOf('\n', rowStart);
    if (newline < 0 || newline >= at) break;
    rowStart = newline + 1;
    line++;
  }
  return {
    line,
    column: at - rowStart + 1,
    focus: at,
    ...excerpt(text, start, text.length, budget - 128),
  };
}
