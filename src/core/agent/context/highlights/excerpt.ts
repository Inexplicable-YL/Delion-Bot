import { bestHighlights, type Highlight } from './sentences';
import type { Voice } from './signals';

interface Span {
  start: number;
  end: number;
}

const omission = '\n[...]\n';
function spanText(text: string, spans: Span[]) {
  let result = '';
  let cursor = 0;
  for (const span of spans) {
    if (span.start < cursor) continue;
    const gap = text.slice(cursor, span.start);
    if (gap.length <= 4 && !gap.trim()) result += gap;
    else if (gap) result += omission;
    result += text.slice(span.start, span.end);
    cursor = span.end;
  }
  return result;
}

function boundary(text: string, at: number) {
  return /[\ud800-\udbff]/.test(text.charAt(at - 1)) && /[\udc00-\udfff]/.test(text.charAt(at))
    ? at - 1
    : at;
}

function edgeLength(
  text: string,
  measure: (value: string) => number,
  budget: number,
  tail: boolean,
) {
  let low = 0;
  let high = Math.min(text.length, budget);
  while (low < high) {
    const length = Math.ceil((low + high) / 2);
    const value = tail
      ? text.slice(boundary(text, text.length - length))
      : text.slice(0, boundary(text, length));
    if (measure(value) <= budget) low = length;
    else high = length - 1;
  }
  return tail ? boundary(text, text.length - low) : boundary(text, low);
}

function chooseSentences(
  candidates: Highlight[],
  measure: (value: string) => number,
  available: number,
) {
  const selected: Span[] = [];
  let remaining = available;
  for (const item of candidates) {
    const size = measure(item.text) + measure(omission);
    if (size > remaining) continue;
    selected.push({ start: item.start, end: item.end });
    remaining -= size;
  }
  return { selected, remaining };
}

export function priorityExcerpt(
  text: string,
  voice: Voice,
  budget: number,
  measure: (value: string) => number = Buffer.byteLength,
) {
  if (budget < 256 || measure(text) <= budget) return;
  const reserve = Math.floor(budget / 5);
  const head = edgeLength(text, measure, reserve, false);
  const tail = edgeLength(text, measure, reserve, true);
  const candidates = bestHighlights(text, voice, { start: head, end: tail, limit: 32 });
  if (!candidates.length) return;
  const available = budget - 2 * reserve - measure(omission);
  const { selected, remaining } = chooseSentences(candidates, measure, available);
  if (!selected.length) return;
  selected.sort((a, b) => a.start - b.start);
  const first = selected[0]!;
  const last = selected.at(-1)!;
  const left = edgeLength(text, measure, reserve + Math.floor(remaining / 2), false);
  const right = edgeLength(text, measure, reserve + Math.ceil(remaining / 2), true);
  const excerpt = spanText(text, [
    { start: 0, end: Math.min(first.start, left) },
    ...selected,
    { start: Math.max(last.end, right), end: text.length },
  ]);
  if (measure(excerpt) <= budget) return excerpt;
}
