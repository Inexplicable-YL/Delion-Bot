import { sourceLines, shortLabel } from '../text-navigation';
import { includesQuery } from '../inspection/page';

interface Source {
  text: string;
  starts: number[];
  unique: Map<string, number>;
}

function indexLines(text: string): Source | undefined {
  const starts = [];
  const unique = new Map<string, number>();
  for (const line of sourceLines(text)) {
    if (starts.length === 65536) return;
    const key = text.slice(line.start, line.end);
    if (line.body.trim()) unique.set(key, unique.has(key) ? -1 : starts.length);
    starts.push(line.start);
  }
  return { text, starts, unique };
}

interface Pair {
  left: number;
  right: number;
}

function orderedAnchors(left: Source, right: Source) {
  const tails: number[] = [];
  const candidates: Pair[] = [];
  const links: number[] = [];
  for (const [key, position] of left.unique) {
    if (position === -1) continue;
    const target = right.unique.get(key);
    if (target === undefined || target === -1) continue;
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      const current = candidates[tails[middle]!]!;
      if (current.right < target) low = middle + 1;
      else high = middle;
    }
    const next = candidates.length;
    candidates.push({ left: position, right: target });
    links.push(low ? tails[low - 1]! : -1);
    tails[low] = next;
  }
  const path: Pair[] = [];
  for (let index = tails.at(-1) ?? -1; index !== -1; index = links[index]!)
    path.push(candidates[index]!);
  return path.reverse();
}

function lineText(source: Source, index: number) {
  return source.text.slice(source.starts[index], source.starts[index + 1]);
}

interface Range {
  offset: number;
  end: number;
  line: number;
  count: number;
}

function range(source: Source, from: number, to: number): Range {
  return {
    offset: source.starts[from] ?? source.text.length,
    end: source.starts[to] ?? source.text.length,
    line: from + 1,
    count: to - from,
  };
}

export function* changedRanges(left: string, right: string) {
  if (left === right) return;
  const a = indexLines(left);
  const b = indexLines(right);
  if (!a || !b) {
    yield {
      before: { offset: 0, end: left.length, line: 1, count: lineCount(left) },
      after: { offset: 0, end: right.length, line: 1, count: lineCount(right) },
    };
    return;
  }
  const anchors = orderedAnchors(a, b);
  anchors.push({ left: a.starts.length, right: b.starts.length });
  let x = 0;
  let y = 0;
  for (const anchor of anchors) {
    let endA = anchor.left;
    let endB = anchor.right;
    while (x < endA && y < endB && lineText(a, x) === lineText(b, y)) {
      x++;
      y++;
    }
    while (x < endA && y < endB && lineText(a, endA - 1) === lineText(b, endB - 1)) {
      endA--;
      endB--;
    }
    if (x < endA || y < endB) yield { before: range(a, x, endA), after: range(b, y, endB) };
    x = anchor.left + 1;
    y = anchor.right + 1;
  }
}

function lineCount(text: string) {
  let count = text.endsWith('\n') || !text ? 0 : 1;
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') count++;
  return count;
}

function detail(span: Range, body: string) {
  const sample = shortLabel(body, 256);
  return { ...span, sample, ...(body !== sample && { shortened: true }) };
}

export function* compareLines(left: string, right: string, query?: string) {
  for (const { before, after } of changedRanges(left, right)) {
    const a = left.slice(before.offset, before.end);
    const b = right.slice(after.offset, after.end);
    if (!includesQuery(query, a, b)) continue;
    yield {
      change: !a ? 'added' : !b ? 'removed' : 'changed',
      before: detail(before, a),
      after: detail(after, b),
    };
  }
}

export function sparsePreview(left: string, right: string, budget: number) {
  if (left.length > 512000 || right.length > 512000) return;
  const rows = [];
  let remaining = budget - 96;
  for (const { before, after } of changedRanges(left, right)) {
    const sample = {
      previous: [before.offset, before.end],
      current: [after.offset, after.end],
      line: after.line,
      text: right.slice(after.offset, after.end),
    };
    const row = JSON.stringify(sample);
    remaining -= Buffer.byteLength(row) + 1;
    if (remaining < 0 || rows.length >= 16) return;
    rows.push(row);
  }
  if (rows.length) return rows.join('\n');
}
