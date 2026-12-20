import { createHash } from 'node:crypto';
import { jsonAt } from '../json-pointer';
import { schemaFragment } from '../connector-results';
import { estimateTokens } from '../connector-tokens';

export interface DefinitionRequest {
  offset?: number;
  revision?: string;
  pointer?: string;
}

export interface Definition {
  name: string;
  description: string;
  parameters: unknown;
  returns?: string;
  effect?: string;
}

export interface CatalogModel {
  contextWindow: number;
  id: string;
}

export function catalogBudget(model?: CatalogModel) {
  const window = model?.contextWindow ?? Infinity;
  return {
    tokens: Math.min(4096, Math.max(512, Math.floor(window / 12))),
    modelId: model?.id,
    count: (value: string) => estimateTokens(value, model?.id),
  };
}

export type CatalogBudget = ReturnType<typeof catalogBudget>;

export function definitionPage(
  definition: Definition,
  request: DefinitionRequest,
  budget: CatalogBudget,
) {
  const { offset = 0, pointer, revision } = request;
  const selected = pointer === undefined ? definition : jsonAt(definition.parameters, pointer);
  const json = JSON.stringify(selected);
  const digest = createHash('sha256').update(json).digest('hex').slice(0, 16);
  if (revision !== undefined && revision !== digest)
    throw new Error('Definition changed. Request again without revision or offset.');
  if (offset >= json.length || (offset && /[\ud800-\udbff]/.test(json[offset - 1]!)))
    throw new Error('Invalid definition offset. Use nextOffset from the previous page.');
  const header = { name: definition.name, revision: digest };
  if (!offset && budget.count(json) + budget.count(JSON.stringify(header)) + 12 <= budget.tokens)
    return { ...header, definition: selected };
  const remaining = budget.tokens - budget.count(JSON.stringify(header)) - 96;
  if (remaining < 16) throw new Error('Insufficient space for definition metadata.');
  const fragment = schemaFragment(json, offset, remaining, budget.modelId);
  return {
    ...header,
    offset,
    text: fragment.text,
    ...(fragment.next !== undefined && {
      nextOffset: fragment.next,
      truncated: true,
      hint: 'Join text fragments. Repeat with revision and nextOffset as offset.',
    }),
  };
}

export function catalogPage<T>(
  values: readonly T[],
  options: { limit?: number; offset?: number },
  budget: CatalogBudget,
  render: (value: T) => object,
) {
  const { offset = 0, limit = 20 } = options;
  const items = [];
  let remaining = budget.tokens - 64;
  for (const value of values.slice(offset, offset + limit)) {
    const row = render(value);
    const cost = budget.count(JSON.stringify(row)) + 1;
    if (cost > remaining) {
      if (!items.length) throw new Error('Catalog entry too large. Select an exact name.');
      break;
    }
    remaining -= cost;
    items.push(row);
  }
  const next = offset + items.length;
  return {
    items,
    total: values.length,
    ...(next < values.length && { nextOffset: next, truncated: true }),
  };
}

export function catalogDescription(description: string, budget: CatalogBudget) {
  const { text, next } = schemaFragment(description, 0, 96, budget.modelId);
  return { description: text, ...(next !== undefined && { descriptionTruncated: true }) };
}
