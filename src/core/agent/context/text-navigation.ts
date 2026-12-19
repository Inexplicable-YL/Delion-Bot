import { fitTextPage } from './result-text';

export interface TextLine {
  number: number;
  start: number;
  end: number;
  body: string;
}

export function* sourceLines(text: string, from = 0, number = 1): Generator<TextLine> {
  let start = from;
  while (start < text.length) {
    const newline = text.indexOf('\n', start);
    const end = newline < 0 ? text.length : newline + 1;
    let stop = newline < 0 ? end : newline;
    if (text[stop - 1] === '\r') stop--;
    yield { number, start, end, body: text.slice(start, stop) };
    number++;
    start = end;
  }
}

export function encodedSize(value: unknown) {
  return Buffer.byteLength(JSON.stringify(value));
}

export function checkedOffset(text: string, offset: number) {
  if (
    offset > text.length ||
    (/[\ud800-\udbff]/.test(text.charAt(offset - 1)) && /[\udc00-\udfff]/.test(text.charAt(offset)))
  )
    throw new Error('Invalid text offset. Use a returned offset or restart at zero.');
  return offset;
}

export function excerpt(text: string, start: number, end: number, budget: number) {
  checkedOffset(text, start);
  const part = fitTextPage(text.slice(start, end), 16384, budget);
  const next = start + part.length;
  return {
    offset: start,
    text: part,
    ...(next < end && { nextOffset: next }),
  };
}

export function shortLabel(value: string, budget: number) {
  if (value.length <= budget && encodedSize(value) <= budget) return value;
  return fitTextPage(value, budget, budget - 3) + '…';
}

export function tailOffset(text: string, end: number, budget: number) {
  checkedOffset(text, end);
  let low = Math.max(0, end - Math.min(16384, budget));
  let high = end;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (encodedSize(text.slice(mid, end)) > budget) low = mid + 1;
    else high = mid;
  }
  if (
    low &&
    /[\ud800-\udbff]/.test(text.charAt(low - 1)) &&
    /[\udc00-\udfff]/.test(text.charAt(low))
  )
    low++;
  if (low === end && end) throw new Error('Insufficient space for the last character.');
  return low;
}

export function matchWindows(
  text: string,
  query: string,
  offset: number,
  limit: number,
  budget: number,
) {
  if (!query) throw new Error('Supply a nonempty literal query to find passages.');
  checkedOffset(text, offset);
  const matches = [];
  let cursor = offset;
  let position = 0;
  let line = 1;
  let remaining = budget - 96;
  while (cursor < text.length) {
    const at = text.indexOf(query, cursor);
    if (at < 0) break;
    if (matches.length === limit || (matches.length && remaining < 512))
      return { matches, nextOffset: at };
    for (
      let next = text.indexOf('\n', position);
      next >= 0 && next < at;
      next = text.indexOf('\n', position)
    ) {
      line++;
      position = next + 1;
    }
    const left = Math.min(192, Math.floor(remaining / 4));
    const before = tailOffset(text, at, left);
    const start = Math.max(before, position);
    const stop = text.indexOf('\n', at + query.length);
    const preview = fitTextPage(
      text.slice(start, stop < 0 ? text.length : stop),
      768,
      Math.min(remaining - 128, 1280),
    );
    const end = start + preview.length;
    const hit = {
      line,
      matchOffset: at,
      offset: start,
      text: preview,
      ...(end < at + query.length && { partial: true }),
    };
    matches.push(hit);
    remaining -= encodedSize(hit) + 1;
    cursor = at + query.length;
  }
  return { matches };
}
