import { compareCounts } from './counts';
import { compareLines } from './ranges';
import { compareDocuments } from './document';
import type { Inspection } from '../inspection/views';
import { encodedSize, shortLabel } from '../text-navigation';

interface Source {
  text: string;
  ref: string;
  tool: string;
  sourceTruncated?: boolean;
  captureIncomplete?: boolean;
  imagesOmitted?: number;
  isError: boolean;
}

const hints = {
  lines:
    'Changed line ranges with UTF-16 offsets, excluding the end. Unmatched regions can contain unchanged lines. Read exact text by ref and offset.',
  diagnostics:
    'Changes in diagnostic counts based on recognized messages. A missing message does not prove the issue is fixed.',
  patterns:
    'Changed log pattern counts. Ignores timestamps, durations and some identifiers. Read original lines by offset.',
  keys: 'JSON changes by pointer, arrays compared by index. Query filters paths. Inspect values by ref and pointer.',
};

function summary(source: Source) {
  return {
    ref: source.ref,
    tool: shortLabel(source.tool, 96),
    length: source.text.length,
    ...(source.isError && { isError: true }),
    ...(source.imagesOmitted && { imagesOmitted: source.imagesOmitted }),
    ...((source.captureIncomplete || source.sourceTruncated) && { partial: true }),
  };
}

function compare(
  before: string,
  after: string,
  view: keyof typeof hints,
  pointer: string | undefined,
  query?: string,
): Iterable<object> {
  switch (view) {
    case 'lines':
      return compareLines(before, after, query);
    case 'keys':
      return compareDocuments(before, after, pointer ?? '', query);
    case 'diagnostics':
      return compareCounts(before, after, true, query);
    case 'patterns':
      return compareCounts(before, after, false, query);
  }
}

export function comparisonPage(before: Source, after: Source, request: Inspection, window: number) {
  const { view = 'lines', offset = 0, limit = 12, pointer, query } = request;
  if (view !== 'lines' && view !== 'keys' && view !== 'diagnostics' && view !== 'patterns')
    throw new Error('Compare lines, keys, diagnostics or patterns.');
  if (view !== 'keys' && pointer !== undefined)
    throw new Error('Use pointer only with keys comparison.');
  const header = {
    view,
    before: summary(before),
    after: summary(after),
    identicalText: before.text === after.text,
    hint: hints[view],
    offset,
  };
  const budget = Math.min(16384, Math.max(2048, Math.floor(window / 2)));
  let remaining = budget - encodedSize(header) - 96;
  const changes = [];
  let index = 0;
  let nextOffset: number | undefined;
  for (const row of compare(before.text, after.text, view, pointer, query)) {
    if (index++ < offset) continue;
    const cost = encodedSize(row) + 1;
    if (changes.length === limit || cost > remaining) {
      if (!changes.length) throw new Error('Comparison entry exceeds the model budget.');
      nextOffset = offset + changes.length;
      break;
    }
    changes.push(row);
    remaining -= cost;
  }
  const text = JSON.stringify({ ...header, changes, nextOffset });
  return {
    content: [{ type: 'text' as const, text }],
    details: { indexPage: true, ...(nextOffset !== undefined && { truncated: true }) },
  };
}
