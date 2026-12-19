import type { ReadPage } from './page';

type Interval = { start: number; end: number };
interface Shared extends Interval {
  ref: string;
  offset: number;
  length: number;
}

class PageText {
  private starts?: number[];
  private bytes?: Buffer;
  constructor(readonly page: ReadPage) {}
  aligned(position: number) {
    if (this.page.unit === 'line' || position === this.page.end) return true;
    this.bytes ??= Buffer.from(this.page.text);
    return (this.bytes[position - this.page.start]! & 0xc0) !== 0x80;
  }
  slice(from: number, to: number) {
    const { text, start, unit } = this.page;
    if (unit === 'byte') {
      this.bytes ??= Buffer.from(text);
      return this.bytes.toString('utf8', from - start, to - start);
    }
    if (!this.starts) {
      this.starts = [0];
      for (let i = 0; i < text.length; i++) if (text[i] === '\n') this.starts.push(i + 1);
    }
    return text.slice(this.starts[from - start] ?? text.length, this.starts[to - start]);
  }
}

function commonRange(previous: PageText, current: PageText, range: Interval): Shared | undefined {
  const { start, end } = range;
  if (
    !previous.aligned(start) ||
    !previous.aligned(end) ||
    !current.aligned(start) ||
    !current.aligned(end)
  )
    return;
  const left = previous.slice(start, end);
  const right = current.slice(start, end);
  if (left !== right || Buffer.byteLength(right) < 512) return;
  const offset = previous.slice(previous.page.start, start).length;
  return { ...range, ref: previous.page.ref, offset, length: left.length };
}

function lineMatches(previous: PageText, current: PageText, range: Interval) {
  const matched: Shared[] = [];
  let start = range.start;
  for (let index = start; index < range.end; index++) {
    if (previous.slice(index, index + 1) === current.slice(index, index + 1)) continue;
    const part = commonRange(previous, current, { start, end: index });
    if (part) matched.push(part);
    start = index + 1;
  }
  const part = commonRange(previous, current, { start, end: range.end });
  if (part) matched.push(part);
  return matched;
}

function overlaps(current: PageText, prior: readonly PageText[]) {
  const selected: Shared[] = [];
  let gaps: Interval[] = [{ start: current.page.start, end: current.page.end }];
  for (const previous of prior) {
    const { start, end, ref } = previous.page;
    if (ref === current.page.ref || end <= current.page.start || start >= current.page.end)
      continue;
    const pending: Interval[] = [];
    for (const gap of gaps) {
      const range = { start: Math.max(start, gap.start), end: Math.min(end, gap.end) };
      if (range.start >= range.end) {
        pending.push(gap);
        continue;
      }
      const whole = commonRange(previous, current, range);
      const parts = whole
        ? [whole]
        : current.page.unit === 'line'
          ? lineMatches(previous, current, range)
          : [];
      let cursor = gap.start;
      for (const item of parts) {
        if (cursor < item.start) pending.push({ start: cursor, end: item.start });
        selected.push(item);
        cursor = item.end;
      }
      if (cursor < gap.end) pending.push({ start: cursor, end: gap.end });
    }
    gaps = pending;
    if (!gaps.length || selected.length >= 12) break;
  }
  return selected.sort((a, b) => a.start - b.start);
}

function compactRead(current: PageText, matches: Shared[]) {
  if (!matches.length || matches.length > 12) return;
  const { unit, ref, start, end, text, footer } = current.page;
  const parts = [
    '[Overlapping ' +
      unit +
      ' ranges omitted. End exclusive. Full page: recall_output ref=' +
      ref +
      '.]',
  ];
  let position = start;
  for (const match of matches) {
    if (position < match.start) parts.push(current.slice(position, match.start));
    parts.push(
      '[Same ' +
        unit +
        's ' +
        match.start +
        '..' +
        match.end +
        ' as recall_output ref=' +
        match.ref +
        ' offset=' +
        match.offset +
        ' length=' +
        match.length +
        ']',
    );
    position = match.end;
  }
  if (position < end) parts.push(current.slice(position, end));
  const body = parts.join('\n');
  if (Buffer.byteLength(body) < Buffer.byteLength(text) * 0.75) return body + footer;
}

export class ReadWindow {
  private readonly pages = new Map<string, PageText[]>();
  clear() {
    this.pages.clear();
  }
  project(page: ReadPage) {
    const key = page.unit + ':' + page.path;
    const earlier = this.pages.get(key) ?? [];
    const current = new PageText(page);
    const content = compactRead(current, overlaps(current, earlier));
    if (!content) {
      earlier.unshift(current);
      if (earlier.length > 8) earlier.pop();
      this.pages.set(key, earlier);
    }
    return content;
  }
}
