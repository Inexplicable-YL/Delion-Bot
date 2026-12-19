import { shortLabel, encodedSize } from '../text-navigation';

const priorityKeys = new Set([
  'error',
  'errors',
  'success',
  'isError',
  'warning',
  'warnings',
  'status',
  'exitCode',
  'timedOut',
  'output_truncated',
  'truncated',
  'limited',
  'hasMore',
  'next',
  'nextOffset',
  'before',
  'nextMatchOffset',
  'nextCallOffset',
  'nextArtifactOffset',
  'full_output_path',
  'captureIncomplete',
  'taskId',
  'tool',
  'ref',
  'total',
  'count',
  'path',
  'name',
  'id',
  'title',
  'url',
]);

function scalar(value: unknown) {
  return value === null || typeof value !== 'object';
}

function fieldPriority(key: string, value: unknown) {
  if (priorityKeys.has(key)) return 3;
  if (scalar(value) && typeof value !== 'string') return 2;
  if (typeof value === 'string' && value.length <= 96) return 1;
  return 0;
}

interface Sample {
  value: unknown;
  partial: boolean;
}

function objectSample(value: Record<string, unknown>, budget: number, depth: number): Sample {
  const entries = Object.entries(value).map(([key, child]) => ({
    key,
    child,
    priority: fieldPriority(key, child),
  }));
  entries.sort((a, b) => b.priority - a.priority);
  const selected: [string, unknown][] = [];
  let remaining = budget - 2;
  let partial = false;
  for (const [index, { key, child }] of entries.entries()) {
    const cost = encodedSize(key) + 2;
    if (cost + 12 > remaining) {
      partial = true;
      continue;
    }
    const fields = Math.min(4, entries.length - index);
    const share = Math.floor((remaining - cost) / fields);
    const room = Math.min(remaining - cost, Math.max(48, share));
    const result = sample(child, room, depth + 1);
    if (!result) {
      partial = true;
      continue;
    }
    const bytes = encodedSize(result.value) + cost;
    if (bytes > remaining) {
      partial = true;
      continue;
    }
    remaining -= bytes;
    selected.push([key, result.value]);
    partial ||= result.partial;
    if (remaining < 16) {
      if (index + 1 < entries.length) partial = true;
      break;
    }
  }
  return { value: Object.fromEntries(selected), partial };
}

function arraySample(value: unknown[], budget: number, depth: number): Sample {
  const indices = [0, value.length - 1, 1, 2, 3, 4, 5, 6, 7];
  const selected = new Map<number, unknown>();
  let remaining = budget - 48;
  let partial = false;
  for (const index of indices) {
    if (index < 0 || index >= value.length || selected.has(index)) continue;
    const count = Math.min(3, value.length - selected.size);
    const room = Math.floor(remaining / count) - 1;
    if (room < 16) break;
    const result = sample(value[index], room, depth + 1);
    if (!result) continue;
    const cost = encodedSize(result.value) + 1;
    if (cost > remaining) continue;
    selected.set(index, result.value);
    partial ||= result.partial;
    remaining -= cost;
  }
  const ordered = [...selected].sort(([a], [b]) => a - b);
  if (selected.size === value.length) return { value: ordered.map(([, item]) => item), partial };
  return {
    value: { length: value.length, sample: Object.fromEntries(ordered) },
    partial: true,
  };
}

function sample(value: unknown, budget: number, depth: number): Sample | undefined {
  if (budget < 8) return;
  if (typeof value === 'string') {
    const text = shortLabel(value, budget);
    return { value: text, partial: text !== value };
  }
  if (value === null || typeof value !== 'object') return { value, partial: false };
  if (depth >= 4) {
    const size = Array.isArray(value) ? value.length : Object.keys(value).length;
    return { value: Array.isArray(value) ? { length: size } : { fields: size }, partial: true };
  }
  return Array.isArray(value)
    ? arraySample(value, budget, depth)
    : objectSample(value as Record<string, unknown>, budget, depth);
}

export function structuredPreview(text: string, budget: number) {
  if (budget < 256 || text.length > 1024 * 1024) return;
  const input = text.trim();
  if (!input.startsWith('{') && !input.startsWith('[')) return;
  let data: unknown;
  try {
    data = JSON.parse(input, (_key: string, value: unknown) => {
      if (
        typeof value === 'number' &&
        (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))
      )
        throw new RangeError();
      return value;
    });
  } catch {
    return;
  }
  const result = sample(data, budget - 64, 0);
  if (!result) return;
  const output = JSON.stringify({ partial: result.partial, preview: result.value });
  if (Buffer.byteLength(output) <= budget) return output;
}
