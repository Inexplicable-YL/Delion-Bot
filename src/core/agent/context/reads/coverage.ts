import { fileOperation } from '../journal/files';
import type { Operation } from '../journal/operations';
import { shortLabel } from '../text-navigation';
import { readPage, type ReadPage } from './page';

interface Interval {
  start: number;
  end: number;
}

interface Observation extends Interval {
  item: Operation;
  path: string;
  unit: ReadPage['unit'];
  bytes: number;
  continuation: boolean;
}

function* observations(items: Iterable<Operation>) {
  for (const item of items) {
    if (item.status !== 'ok' || item.issue || !item.args) continue;
    const file = fileOperation(item);
    if (!file) continue;
    if (file.change) {
      yield { change: true as const, path: file.path };
      continue;
    }
    if (!item.result) continue;
    const page = readPage(item.result, item.args);
    if (!page) continue;
    const { path, start, end, unit, text, footer } = page;
    yield {
      change: false as const,
      path,
      start,
      end,
      unit,
      item,
      bytes: Buffer.byteLength(text),
      continuation: Boolean(footer),
    };
  }
}

function combinedRanges(observations: readonly Observation[]) {
  const ranges: Interval[] = [];
  const ordered = observations.slice().sort((a, b) => a.start - b.start || a.end - b.end);
  for (const { start, end } of ordered) {
    if (start === end) continue;
    const last = ranges.at(-1);
    if (!last || last.end < start) ranges.push({ start, end });
    else last.end = Math.max(last.end, end);
  }
  return ranges;
}

function coveragePages(observations: Observation[], laterChange: boolean) {
  const ranges = combinedRanges(observations);
  const last = observations.at(-1)!;
  const since = last.unit === 'byte' ? 0 : 1;
  const observed = ranges.reduce((sum, range) => sum + range.end - range.start, 0);
  const total = observations.reduce((sum, range) => sum + range.end - range.start, 0);
  const gaps: Interval[] = [];
  let position = since;
  for (const range of ranges) {
    if (position < range.start) gaps.push({ start: position, end: range.start });
    position = range.end;
  }
  const latest = observations
    .slice(-5)
    .reverse()
    .map(({ start, end, item, continuation }) => ({
      start,
      end,
      ref: item.ref,
      ...(continuation && { more: true }),
    }));
  return {
    item: last.item,
    data: {
      path: shortLabel(last.path, 256),
      unit: last.unit,
      pages: observations.length,
      observed,
      repeated: total - observed,
      textBytes: observations.reduce((sum, page) => sum + page.bytes, 0),
      ranges: ranges.slice(0, 5),
      gaps: gaps.slice(0, 5),
      ...(ranges.length > 5 && { rangeCount: ranges.length }),
      ...(gaps.length > 5 && { gapCount: gaps.length }),
      ...(laterChange && { laterChange }),
      latest,
    },
  };
}

export function readCoverage(items: Iterable<Operation>) {
  const files = new Map<string, Map<ReadPage['unit'], Observation[]>>();
  const groups = [];
  for (const row of observations(items)) {
    if (row.change) {
      const old = files.get(row.path);
      if (old) for (const reads of old.values()) groups.push(coveragePages(reads, true));
      files.delete(row.path);
      continue;
    }
    const sets = files.get(row.path) ?? new Map<ReadPage['unit'], Observation[]>();
    const reads = sets.get(row.unit) ?? [];
    reads.push(row);
    sets.set(row.unit, reads);
    files.set(row.path, sets);
  }
  for (const sets of files.values())
    for (const reads of sets.values()) groups.push(coveragePages(reads, false));
  return groups.sort((a, b) => a.item.timestamp - b.item.timestamp);
}
