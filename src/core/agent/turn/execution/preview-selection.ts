import { objectNode } from '../assembly/schema-cost';
const identity = new Set([
  'id',
  'toolName',
  'toolCallId',
  'callId',
  'name',
  'status',
  'isError',
  'ok',
  'success',
  'tool',
  'exitCode',
  'toolSucceeded',
]);
const continuation = new Set([
  'next',
  'cursor',
  'nextOffset',
  'nextPage',
  'full_output_path',
  'truncated',
  'offset',
  'nextCursor',
  'hasMore',
  'truncation',
  'saved',
]);
const evidence = new Set([
  'error',
  'errors',
  'reason',
  'code',
  'message',
  'failed',
  'failure',
  'stderr',
  'exception',
  'diagnostics',
]);
const summaries = new Set([
  'summary',
  'title',
  'total',
  'count',
  'duration',
  'path',
  'file',
  'url',
  'line',
  'result',
  'results',
  'data',
]);
export function priority(key: string) {
  if (identity.has(key)) return 0;
  if (evidence.has(key)) return 1;
  if (continuation.has(key)) return 2;
  if (summaries.has(key)) return 3;
  return 4;
}
export function failed(value: unknown) {
  if (!objectNode(value)) return false;
  if (
    value.isError === true ||
    value.ok === false ||
    value.success === false ||
    value.failed === true
  )
    return true;
  if (typeof value.exitCode === 'number' && value.exitCode !== 0) return true;
  if (value.error && (!Array.isArray(value.error) || value.error.length)) return true;
  if (Array.isArray(value.errors) && value.errors.length) return true;
  return (
    typeof value.status === 'string' &&
    /^(?:failed|error|rejected|cancelled|aborted|timeout|timed_out)$/i.test(value.status)
  );
}
function sample(from: number, to: number, count: number) {
  if (count <= 0 || from >= to) return [];
  if (to - from <= count) return Array.from({ length: to - from }, (_, i) => i + from);
  if (count === 1) return [from];
  return Array.from(
    { length: count },
    (_, i) => from + Math.round((i * (to - from - 1)) / (count - 1)),
  );
}
export function arraySelection(items: unknown[], capacity: number, inspect: number) {
  const candidates = sample(0, items.length, inspect);
  const errors = candidates.filter((index) => failed(items[index]));
  const selected = new Set<number>();
  for (const position of sample(0, errors.length, capacity)) selected.add(errors[position]!);
  for (const position of sample(0, items.length, capacity - selected.size)) selected.add(position);
  if (selected.size < capacity) {
    for (const index of candidates) {
      if (selected.size >= capacity) break;
      selected.add(index);
    }
  }
  return Array.from(selected).sort((a, b) => a - b);
}
export function fieldSelection(data: Record<string, unknown>, max: number) {
  const groups: string[][] = [[], [], [], [], []];
  let count = 0;
  for (const key in data) {
    if (!Object.hasOwn(data, key)) continue;
    count++;
    if (key.length > 1024) continue;
    const group = groups[priority(key)]!;
    if (group.length < max) group.push(key);
  }
  return { count, fields: groups.flat().slice(0, max) };
}
