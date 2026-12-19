import { jsonAt, pointerPart } from '../../../capabilities/json-pointer';
import { includesQuery } from '../inspection/page';
import { parseDocument } from '../inspection/json';
import { shortLabel } from '../text-navigation';

function describe(value: unknown) {
  if (value === undefined) return;
  if (value === null) return { kind: 'null' };
  if (typeof value === 'string') {
    const sample = shortLabel(value, 160);
    return {
      kind: 'string',
      length: value.length,
      sample,
      ...(sample !== value && { shortened: true }),
    };
  }
  if (Array.isArray(value)) return { kind: 'array', length: value.length };
  if (typeof value === 'object') return { kind: 'object', fields: Object.keys(value).length };
  return { kind: typeof value, value };
}

function objectNode(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function* compareNodes(
  before: unknown,
  after: unknown,
  path: string,
  depth: number,
  query?: string,
): Generator<object> {
  if (Object.is(before, after)) return;
  if (depth > 128)
    throw new Error('Nesting exceeds the comparison limit. Select a deeper pointer.');
  if (Array.isArray(before) && Array.isArray(after)) {
    for (let index = 0; index < Math.max(before.length, after.length); index++) {
      yield* compareNodes(before[index], after[index], path + '/' + index, depth + 1, query);
    }
    return;
  }
  if (objectNode(before) && objectNode(after)) {
    for (const key of Object.keys(after)) {
      const prior = Object.hasOwn(before, key) ? before[key] : undefined;
      yield* compareNodes(prior, after[key], path + '/' + pointerPart(key), depth + 1, query);
    }
    for (const key of Object.keys(before)) {
      if (Object.hasOwn(after, key)) continue;
      yield* compareNodes(before[key], undefined, path + '/' + pointerPart(key), depth + 1, query);
    }
    return;
  }
  if (!includesQuery(query, path)) return;
  const pointer = shortLabel(path, 320);
  yield {
    change: before === undefined ? 'added' : after === undefined ? 'removed' : 'changed',
    ...(pointer === path ? { pointer } : { pointerPreview: pointer }),
    before: describe(before),
    after: describe(after),
  };
}

export function compareDocuments(left: string, right: string, pointer: string, query?: string) {
  const a = jsonAt(parseDocument(left), pointer);
  const b = jsonAt(parseDocument(right), pointer);
  return compareNodes(a, b, pointer, 0, query);
}
