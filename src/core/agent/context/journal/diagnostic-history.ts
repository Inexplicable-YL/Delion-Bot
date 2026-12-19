import type { Operation } from './operations';
import { diagnostics } from '../inspection/diagnostics';
import { shortLabel } from '../text-navigation';

type Diagnostic = ReturnType<typeof diagnostics> extends Generator<infer T> ? T : never;

interface Occurrence {
  item: Operation;
  diagnostic: Diagnostic;
  count: number;
}

interface Trend {
  first: Occurrence;
  latest: Occurrence;
  previous?: Occurrence;
  reports: number;
  occurrences: number;
}

function outputDiagnostics(item: Operation) {
  if (!item.result || !item.ref) return;
  if (item.tool !== 'command' && item.tool !== 'task_output' && item.tool !== 'run_code') return;
  const text = item.result.content
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('\n');
  if (text) return diagnostics(text);
}

function signature(item: Operation, diagnostic: Diagnostic) {
  const { severity, code, text } = diagnostic;
  const path = diagnostic.location?.path;
  const normalized = path ? text.replace(/(?:\(\d+,\d+\)|:\d+(?::\d+)?)(?=[:\s)])/, ':#') : text;
  return JSON.stringify([item.tool, severity, code, path, normalized]);
}

export function diagnosticHistory(operations: Iterable<Operation>) {
  const groups = new Map<string, Trend>();
  let evicted = 0;
  for (const item of operations) {
    const records = outputDiagnostics(item);
    if (!records) continue;
    for (const diagnostic of records) {
      const key = signature(item, diagnostic);
      const previous = groups.get(key);
      if (previous?.latest.item === item) {
        previous.latest.count++;
        previous.occurrences++;
        continue;
      }
      const occurrence = { item, diagnostic, count: 1 };
      const trend: Trend = {
        first: previous?.first ?? occurrence,
        previous: previous?.latest,
        latest: occurrence,
        reports: (previous?.reports ?? 0) + 1,
        occurrences: (previous?.occurrences ?? 0) + 1,
      };
      groups.delete(key);
      groups.set(key, trend);
      if (groups.size > 4096) {
        groups.delete(groups.keys().next().value!);
        evicted++;
      }
    }
  }
  return { groups: groups.values(), evicted };
}

function location(occurrence: Occurrence) {
  return {
    ref: occurrence.item.ref,
    offset: occurrence.diagnostic.offset,
    line: occurrence.diagnostic.line,
    count: occurrence.count,
    ...(occurrence.item.issue && { issue: occurrence.item.issue }),
  };
}

export function diagnosticRecord(group: Trend) {
  const { first, latest, previous, occurrences, reports } = group;
  const { severity, code, text, location: source } = latest.diagnostic;
  return {
    severity,
    code,
    source,
    sample: shortLabel(text, 320),
    occurrences,
    reports,
    ...location(latest),
    ...(first !== latest && { first: location(first) }),
    ...(previous && previous !== first && { previous: location(previous) }),
  };
}
