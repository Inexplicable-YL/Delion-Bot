import { createHash } from 'node:crypto';
import { jsonAt, pointerPart } from '../json-pointer';
import { type CatalogBudget, catalogDescription, catalogPage } from './definition';
import type { ProgramLookup } from './program';

type SavedValue = { json: string; description: string };
export type SavedValues = Map<string, SavedValue>;

function kind(value: unknown) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function shape(value: unknown) {
  const type = kind(value);
  if (Array.isArray(value) || typeof value === 'string') return { type, length: value.length };
  if (value && typeof value === 'object') return { type, fields: Object.keys(value).length };
  return { type };
}

function matches(query: string | undefined, ...values: string[]) {
  if (!query) return true;
  const term = query.normalize('NFKC').toLowerCase();
  return values.some((value) => value.normalize('NFKC').toLowerCase().includes(term));
}

function storedCatalog(saved: SavedValues, request: ProgramLookup, budget: CatalogBudget) {
  if (request.pointer !== undefined) throw new Error('Select a stored name before using pointer.');
  let bytes = 0;
  const hash = createHash('sha256');
  const candidates = [];
  for (const [key, { description, json }] of saved) {
    const size = Buffer.byteLength(json);
    bytes += Buffer.byteLength(key) + Buffer.byteLength(description) + size;
    hash.update(JSON.stringify([key, description])).update(json);
    if (matches(request.query, key, description)) candidates.push({ key, description, json, size });
  }
  const revision = hash.digest('hex').slice(0, 16);
  if (request.revision !== undefined && request.revision !== revision)
    throw new Error('Stored entries changed. List again without revision or offset.');
  const page = catalogPage(
    candidates,
    request,
    { ...budget, tokens: budget.tokens - 64 },
    ({ key, description, json, size }) => ({
      name: key,
      jsonBytes: size,
      ...(description && catalogDescription(description, budget)),
      ...shape(JSON.parse(json)),
    }),
  );
  return { revision, keys: saved.size, bytes, ...page };
}

interface Field {
  occurrences: number;
  types: Map<string, number>;
  minLength?: number;
  maxLength?: number;
}

function fieldSummary(rows: unknown[], query?: string) {
  const fields = new Map<string, Field>();
  const types = new Map<string, number>();
  let observed = 0;
  for (const value of rows) {
    if (observed >= 256 || fields.size >= 1024) break;
    observed++;
    const type = kind(value);
    types.set(type, (types.get(type) ?? 0) + 1);
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    for (const [key, child] of Object.entries(value)) {
      if (!matches(query, key)) continue;
      const field: Field = fields.get(key) ?? { occurrences: 0, types: new Map() };
      field.occurrences++;
      const name = kind(child);
      field.types.set(name, (field.types.get(name) ?? 0) + 1);
      if (typeof child === 'string' || Array.isArray(child)) {
        field.minLength = Math.min(field.minLength ?? Infinity, child.length);
        field.maxLength = Math.max(field.maxLength ?? 0, child.length);
      }
      fields.set(key, field);
    }
  }
  return { fields, observed, types: Object.fromEntries(types) };
}

function fieldName(key: string, budget: CatalogBudget) {
  if (budget.count(JSON.stringify(key)) < 96) return { field: key };
  const { description } = catalogDescription(key, budget);
  return { field: description, shortened: true };
}

function storedShape(
  value: unknown,
  pointer: string,
  request: ProgramLookup,
  budget: CatalogBudget,
) {
  if (Array.isArray(value)) {
    const { observed, types, fields } = fieldSummary(value, request.query);
    const page = catalogPage(
      [...fields],
      request,
      { ...budget, tokens: budget.tokens - 64 },
      ([key, field]) => ({
        ...fieldName(key, budget),
        occurrences: field.occurrences,
        types: Object.fromEntries(field.types),
        minLength: field.minLength,
        maxLength: field.maxLength,
      }),
    );
    return { ...shape(value), sampled: observed, types, ...page };
  }
  if (!value || typeof value !== 'object') return shape(value);
  const entries = Object.entries(value).filter(([key]) => matches(request.query, key));
  const page = catalogPage(entries, request, budget, ([key, child]) => {
    const path = pointer + '/' + pointerPart(key);
    return {
      ...fieldName(key, budget),
      ...shape(child),
      ...(budget.count(JSON.stringify(path)) <= 96 && { pointer: path }),
    };
  });
  return { ...shape(value), ...page };
}

export function inspectStoredValues(
  saved: SavedValues,
  request: ProgramLookup,
  budget: CatalogBudget,
) {
  const { name, pointer = '', revision } = request;
  if (!name) return storedCatalog(saved, request, budget);
  const entry = saved.get(name);
  if (!entry)
    throw new Error('No such key in the current live session. List stored entries again.');
  const digest = createHash('sha256').update(entry.json).digest('hex').slice(0, 16);
  if (revision !== undefined && revision !== digest)
    throw new Error('Stored value changed. Inspect again without revision or offset.');
  const root: unknown = JSON.parse(entry.json);
  const value = jsonAt(root, pointer);
  const header = { name, revision: digest, jsonBytes: Buffer.byteLength(entry.json) };
  const room = budget.tokens - budget.count(JSON.stringify(header)) - 32;
  return { ...header, ...storedShape(value, pointer, request, { ...budget, tokens: room }) };
}
