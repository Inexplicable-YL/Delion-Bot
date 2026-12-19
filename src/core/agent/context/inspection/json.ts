import { jsonAt, pointerPart } from '../../../capabilities/json-pointer';
import { excerpt, shortLabel, sourceLines } from '../text-navigation';
import { collectPage, includesQuery, type PageOptions } from './page';

type Field = {
  key: string;
  kind: string;
  length?: number;
  preview?: string;
  pointer?: string;
};

function kind(value: unknown) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function describe(key: string, value: unknown): Field {
  const item: Field = { key: shortLabel(key, 192), kind: kind(value) };
  if (typeof value === 'string') {
    item.length = value.length;
    item.preview = shortLabel(value, 240);
  } else if (Array.isArray(value)) item.length = value.length;
  else if (value && typeof value === 'object') item.length = Object.keys(value).length;
  else item.preview = String(value);
  return item;
}

function* children(value: unknown) {
  if (Array.isArray(value)) {
    for (const [i, child] of value.entries()) yield { key: String(i), child };
  } else if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) yield { key, child };
  } else throw new Error('The selected value has no keys. Use value instead.');
}

export function parseDocument(text: string) {
  try {
    const root: unknown = JSON.parse(text, (_key: string, value: unknown) => {
      if (
        typeof value === 'number' &&
        (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))
      )
        throw new RangeError();
      return value;
    });
    return root;
  } catch (error) {
    if (error instanceof RangeError)
      throw new Error(
        'JSON nesting or number exceeds safe limits. Read raw text to preserve precision.',
      );
    throw new Error(
      'Expected one complete JSON document. Use records for JSON Lines or inspect the raw output.',
    );
  }
}

function keyPage(root: unknown, pointer: string, options: PageOptions) {
  const node = jsonAt(root, pointer);
  function* rows() {
    let index = 0;
    for (const { key, child } of children(node)) {
      const position = index++;
      if (position < options.offset || !includesQuery(options.query, key)) continue;
      const field = describe(key, child);
      const path = pointer + '/' + pointerPart(key);
      if (path.length <= 256) field.pointer = path;
      yield { position, value: { index: position, ...field } };
    }
  }
  return {
    kind: kind(node),
    ...collectPage(rows(), options),
  };
}

function valuePage(root: unknown, pointer: string, options: PageOptions) {
  const node = jsonAt(root, pointer);
  const text = typeof node === 'string' ? node : JSON.stringify(node);
  return {
    kind: kind(node),
    valueLength: text.length,
    ...excerpt(text, options.offset, text.length, options.budget - 96),
  };
}

interface Column {
  name: string;
  count: number;
  types: Map<string, number>;
  example?: string;
}

function arrayColumns(rows: readonly unknown[], options: PageOptions) {
  const columns = new Map<string, Column>();
  let objects = 0;
  let capped = false;
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    objects++;
    for (const [name, value] of Object.entries(row)) {
      if (!includesQuery(options.query, name)) continue;
      let column = columns.get(name);
      if (!column) {
        if (columns.size === 2048) {
          capped = true;
          continue;
        }
        column = { name, count: 0, types: new Map() };
        columns.set(name, column);
      }
      column.count++;
      const type = kind(value);
      column.types.set(type, (column.types.get(type) ?? 0) + 1);
      if (column.example === undefined && value !== null)
        column.example = describe(name, value).preview;
    }
  }
  function* fields() {
    let position = 0;
    for (const column of columns.values()) {
      const { name, count, types, example } = column;
      yield {
        position: position++,
        value: {
          name: shortLabel(name, 240),
          present: count,
          missing: objects - count,
          types: Object.fromEntries(types),
          example,
        },
      };
    }
  }
  return {
    objects,
    total: rows.length,
    ...(capped && { columnsTruncated: true }),
    ...collectPage(fields(), options),
  };
}

function rowPreview(value: unknown, fields?: string[]) {
  if (!fields?.length) {
    if (value === null || typeof value !== 'object') return describe('', value);
    return { kind: kind(value), preview: shortLabel(JSON.stringify(value), 640) };
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return describe('', value);
  const selected: Field[] = [];
  for (const key of fields) {
    if (Object.hasOwn(value, key))
      selected.push(describe(key, (value as Record<string, unknown>)[key]));
  }
  return { fields: selected };
}

function arrayPage(array: readonly unknown[], options: PageOptions, fields?: string[]) {
  function* rows() {
    for (let i = options.offset; i < array.length; i++) {
      const item = array[i];
      if (options.query && !includesQuery(options.query, JSON.stringify(item))) continue;
      yield {
        position: i,
        value: {
          index: i,
          ...rowPreview(item, fields),
        },
      };
    }
  }
  return { total: array.length, ...collectPage(rows(), options) };
}

export function recordsPage(text: string, options: PageOptions, fields?: string[]) {
  function* records() {
    for (const line of sourceLines(text)) {
      if (
        line.start < options.offset ||
        !line.body.trim() ||
        !includesQuery(options.query, line.body)
      )
        continue;
      const at = { line: line.number, offset: line.start };
      try {
        const record = parseDocument(line.body);
        yield { position: line.start, value: { ...at, ...rowPreview(record, fields) } };
      } catch {
        yield {
          position: line.start,
          value: { ...at, unparsed: true, preview: shortLabel(line.body, 320) },
        };
      }
    }
  }
  return collectPage<object>(records(), options);
}

export function jsonPage(
  text: string,
  view: 'keys' | 'value' | 'columns' | 'rows',
  pointer: string,
  options: PageOptions,
  fields?: string[],
) {
  const root = parseDocument(text);
  if (view === 'keys') return keyPage(root, pointer, options);
  if (view === 'value') return valuePage(root, pointer, options);
  const node = jsonAt(root, pointer);
  if (!Array.isArray(node))
    throw new Error('Select an array using pointer. Inspect keys to locate it.');
  return view === 'columns' ? arrayColumns(node, options) : arrayPage(node, options, fields);
}
