import { sourceLines, shortLabel, encodedSize } from '../text-navigation';
import { markdownHeadings } from '../markdown-navigation';
import { diagnostics } from './diagnostics';
import { patchSections } from './diff';

function sampleLines(text: string) {
  let count = 0;
  let nonempty = 0;
  let longest = 0;
  let first: string | undefined;
  let last: string | undefined;
  let firstOffset = 0;
  let lastOffset = 0;
  let markdown = false;
  let patch = false;
  let records = 0;
  for (const row of sourceLines(text)) {
    count++;
    longest = Math.max(longest, row.body.length);
    const trimmed = row.body.trim();
    if (!trimmed) continue;
    if (!first) {
      first = trimmed;
      firstOffset = row.start;
    }
    last = trimmed;
    lastOffset = row.start;
    nonempty++;
    if (/^#{1,6}\s|^(?:=+|-{3,})$/.test(trimmed)) markdown = true;
    if (/^(?:diff --git |@@ -\d+)/.test(trimmed)) patch = true;
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) records++;
  }
  return {
    lines: count,
    nonempty,
    longest,
    first,
    last,
    firstOffset,
    lastOffset,
    markdown,
    patch,
    records,
  };
}

export function textOverview(text: string, budget: number) {
  const sample = sampleLines(text);
  const { lines, nonempty, longest, first, last, firstOffset, lastOffset } = sample;
  const counts = { failure: 0, error: 0, warning: 0, trace: 0 };
  let firstDiagnostic: number | undefined;
  for (const row of diagnostics(text)) {
    counts[row.severity]++;
    firstDiagnostic ??= row.offset;
  }
  const suggestions: string[] = [];
  const info: Record<string, unknown> = {
    lines,
    nonempty,
    longest,
    bytes: Buffer.byteLength(text),
    suggestedViews: suggestions,
  };
  if (firstDiagnostic !== undefined) {
    info.possibleDiagnostics = counts;
    info.firstDiagnostic = firstDiagnostic;
    suggestions.push('diagnostics');
  }
  if (sample.patch) {
    let hunks = 0;
    let files = 0;
    let added = 0;
    let removed = 0;
    for (const part of patchSections(text)) {
      if ('context' in part) hunks++;
      else {
        files++;
        added += part.added;
        removed += part.removed;
      }
    }
    if (files) {
      info.patch = { hunks, files, added, removed };
      suggestions.push('files', 'hunks');
    }
  }
  if (sample.markdown && !sample.patch) {
    const headings = markdownHeadings(text);
    if (headings.length) {
      info.headings = headings.length;
      suggestions.push('outline', 'section');
    }
  }
  if (sample.records > 1 && sample.records === nonempty) suggestions.push('records');
  else if (
    first &&
    last &&
    ((first.startsWith('[') && last.endsWith(']')) || (first.startsWith('{') && last.endsWith('}')))
  ) {
    suggestions.push('keys', 'value');
    if (first.startsWith('[')) suggestions.push('columns', 'rows');
  }
  if (lines > 1) suggestions.push('lines', 'tail');
  const label = Math.min(320, Math.floor((budget - encodedSize(info) - 128) / 2));
  if (first && label > 32) info.first = { offset: firstOffset, text: shortLabel(first, label) };
  if (last && firstOffset !== lastOffset && label > 32)
    info.last = { offset: lastOffset, text: shortLabel(last, label) };
  return info;
}
