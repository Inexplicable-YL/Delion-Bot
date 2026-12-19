import type { AgentMessage } from '@earendil-works/pi-agent-core';

type Result = Extract<AgentMessage, { role: 'toolResult' }>;
const pageLength = 16_384;

function* textParts(message: Result) {
  let first = true;
  for (const block of message.content) {
    if (block.type !== 'text') continue;
    if (!first) yield '\n';
    first = false;
    yield block.text;
  }
}

export function findResultText(message: Result, query: string, offset = 0) {
  let position = 0;
  let tail = '';
  const acrossBlocks = query.includes('\n');
  for (const block of textParts(message)) {
    if (position + block.length <= offset) {
      position += block.length;
      continue;
    }
    const part = position < offset ? block.slice(offset - position) : block;
    position = Math.max(position, offset);
    if (acrossBlocks && tail) {
      const boundary = tail + part.slice(0, query.length - 1);
      const at = boundary.indexOf(query);
      if (at >= 0) return position - tail.length + at;
    }
    const at = part.indexOf(query);
    if (at >= 0) return position + at;
    position += part.length;
    if (acrossBlocks && query.length > 1) {
      const keep = query.length - 1;
      tail = part.length >= keep ? part.slice(-keep) : (tail + part).slice(-keep);
    }
  }
  return -1;
}

export function resultTextPage(message: Result, offset: number, byteLimit: number) {
  let skip = offset;
  const pieces: string[] = [];
  let remaining = pageLength + 1;
  for (const part of textParts(message)) {
    if (skip >= part.length) {
      skip -= part.length;
      continue;
    }
    if (
      skip > 0 &&
      /[\ud800-\udbff]/.test(part.charAt(skip - 1)) &&
      /[\udc00-\udfff]/.test(part.charAt(skip))
    )
      throw new Error('Invalid output offset. Restart from 0 or use nextOffset.');
    const slice = part.slice(skip, skip + remaining);
    pieces.push(slice);
    remaining -= slice.length;
    skip = 0;
    if (!remaining) break;
  }
  const text = pieces.join('');
  return fitTextPage(text, pageLength, byteLimit);
}

export function fitTextPage(text: string, pageLength: number, byteLimit: number) {
  let end = Math.min(pageLength, text.length);
  const insidePair = (index: number) =>
    /[\ud800-\udbff]/.test(text.charAt(index - 1)) && /[\udc00-\udfff]/.test(text.charAt(index));
  if (insidePair(end)) end--;
  const fits = (length: number) =>
    Buffer.byteLength(JSON.stringify(text.slice(0, length))) <= byteLimit;
  if (Number.isFinite(byteLimit) && !fits(end)) {
    let low = 0;
    let high = end;
    while (low < high) {
      let middle = Math.ceil((low + high) / 2);
      if (insidePair(middle)) middle++;
      if (fits(middle)) low = middle;
      else {
        high = middle - 1;
        if (insidePair(high)) high--;
      }
    }
    end = low;
  }
  if (!end && text.length)
    throw new Error('The output metadata leaves no room for text in this model window.');
  return text.slice(0, end);
}
