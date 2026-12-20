import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { JsonValue } from '@earendil-works/pi-ai';
import { estimateTokens } from './connector-tokens';
import { connectorDefinition, schemaFragment } from './connector-results';
import { jsonAt, pointerPart } from './json-pointer';

export type CatalogView = 'servers' | 'summary' | 'loaded' | 'fields';

interface CatalogRequest {
  matches: readonly ToolDefinition[];
  loaded: ReadonlySet<string>;
  view: CatalogView;
  offset: number;
  limit: number;
  budget: number;
  pointer?: string;
  modelId?: string;
}

type Entry = Record<string, JsonValue>;
function page(
  request: CatalogRequest,
  total: number,
  render: (index: number) => Entry,
  hint: string,
) {
  const { view, offset, limit, budget } = request;
  const items: Entry[] = [];
  let remaining = budget - estimateTokens(hint, request.modelId) - 96;
  for (let i = offset; i < total && items.length < limit; i++) {
    const row = render(i);
    let cost = estimateTokens(JSON.stringify(row), request.modelId) + 1;
    if (cost > remaining) {
      if (items.length) break;
      const compact = { ...row };
      delete compact.description;
      delete compact.examples;
      delete compact.required;
      delete compact.options;
      cost = estimateTokens(JSON.stringify(compact), request.modelId) + 1;
      if (cost > remaining)
        throw new Error(
          'Catalog item is too large. Use the full schema view with a narrower query.',
        );
      items.push(compact);
    } else items.push(row);
    remaining -= cost;
  }
  const next = offset + items.length;
  return {
    view,
    items,
    total,
    hint,
    ...(next < total && { nextOffset: next, truncated: true }),
  };
}

function serverCatalog(request: CatalogRequest) {
  const groups = new Map<
    string,
    { server: string; tools: number; loaded: number; examples: string[] }
  >();
  for (const tool of request.matches) {
    const server = tool.namespace?.name ?? '';
    const row = groups.get(server) ?? { server, tools: 0, loaded: 0, examples: [] };
    row.tools++;
    if (request.loaded.has(tool.name)) row.loaded++;
    if (row.examples.length < 3) row.examples.push(tool.name);
    groups.set(server, row);
  }
  const rows = [...groups.values()];
  return page(
    request,
    rows.length,
    (index) => ({ ...rows[index]! }),
    'Filter by server and use view summary to browse tools.',
  );
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((part): part is string => typeof part === 'string')
    : [];
}

function describeField(schema: unknown, modelId?: string) {
  if (!record(schema)) return {};
  const row: Entry = {};
  const type = schema.type;
  if (typeof type === 'string') row.type = type;
  else if (Array.isArray(type)) row.type = strings(type);
  if (typeof schema.description === 'string')
    row.description = schemaFragment(schema.description, 0, 80, modelId).text;
  if (typeof schema.$ref === 'string') row.ref = schema.$ref;
  if (record(schema.properties)) row.fields = Object.keys(schema.properties).length;
  if (Array.isArray(schema.enum)) {
    row.optionCount = schema.enum.length;
    row.options = schema.enum
      .slice(0, 8)
      .filter(
        (v): v is number | string | boolean =>
          typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string',
      );
  }
  if (record(schema.items) && typeof schema.items.type === 'string')
    row.itemType = schema.items.type;
  for (const key of ['oneOf', 'anyOf', 'allOf']) {
    const branches = schema[key];
    if (Array.isArray(branches)) row[key] = branches.length;
  }
  for (const key of [
    'minimum',
    'maximum',
    'minItems',
    'maxItems',
    'minLength',
    'maxLength',
    'format',
  ]) {
    const value = schema[key];
    if (typeof value === 'number' || typeof value === 'string') row[key] = value;
  }
  return row;
}

function fieldCatalog(request: CatalogRequest) {
  const { matches, pointer = '' } = request;
  if (matches.length !== 1) throw new Error('Use one exact tool name to inspect its input fields.');
  const schema = jsonAt(matches[0]!.parameters, pointer);
  const entries: { name: string; pointer: string; value: unknown; required?: boolean }[] = [];
  if (record(schema)) {
    const required = new Set(strings(schema.required));
    if (record(schema.properties)) {
      for (const [name, value] of Object.entries(schema.properties))
        entries.push({
          name,
          pointer: pointer + '/properties/' + pointerPart(name),
          value,
          required: required.has(name),
        });
    }
    for (const key of ['items', 'additionalProperties', 'not', 'if', 'then', 'else']) {
      if (record(schema[key]))
        entries.push({ name: key, pointer: pointer + '/' + key, value: schema[key] });
    }
    for (const key of ['oneOf', 'allOf', 'anyOf', 'prefixItems']) {
      const branches = schema[key];
      if (Array.isArray(branches)) {
        for (const [i, value] of branches.entries())
          entries.push({ name: key + ' ' + i, pointer: pointer + '/' + key + '/' + i, value });
      }
    }
    for (const key of ['$defs', 'definitions', 'patternProperties']) {
      const definitions = schema[key];
      if (record(definitions)) {
        for (const [name, value] of Object.entries(definitions))
          entries.push({ name, pointer: pointer + '/' + key + '/' + pointerPart(name), value });
      }
    }
  }
  if (!entries.length) entries.push({ name: matches[0]!.name, pointer, value: schema });
  return page(
    request,
    entries.length,
    (index) => {
      const { value, name, pointer, required } = entries[index]!;
      return {
        name,
        pointer,
        ...(required !== undefined && { required }),
        ...describeField(value, request.modelId),
      };
    },
    'Partial field summaries only. Follow pointer for nested fields. Load the complete schema before calling.',
  );
}

export function browseConnectors(request: CatalogRequest) {
  const { matches, loaded, view } = request;
  if (view === 'servers') return serverCatalog(request);
  if (view === 'fields') return fieldCatalog(request);
  const tools = view === 'loaded' ? matches.filter((tool) => loaded.has(tool.name)) : matches;
  return page(
    request,
    tools.length,
    (index) => {
      const tool = tools[index]!;
      const { name, server, description, parameters } = connectorDefinition(tool);
      const { text, next } = schemaFragment(description, 0, 96, request.modelId);
      const required = record(parameters) ? strings(parameters.required) : [];
      return {
        name,
        server,
        loaded: loaded.has(name),
        description: text,
        ...(next !== undefined && { descriptionTruncated: true }),
        required: required.slice(0, 8),
        requiredCount: required.length,
        schemaTokens: estimateTokens(JSON.stringify(parameters), request.modelId),
      };
    },
    'Browse only. Request an exact tool name with view schema to load it.',
  );
}
