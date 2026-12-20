import type { ExtensionToolContext } from '@earendil-works/pi-coding-agent';
import {
  type CatalogBudget,
  type CatalogModel,
  catalogDescription,
  catalogPage,
  definitionPage,
  type DefinitionRequest,
} from './definition';
import { estimateTokens } from '../connector-tokens';
import { catalogSearch } from './search';

export interface ProgramLookup extends DefinitionRequest {
  stored?: boolean;
  name?: string;
  query?: string;
  limit?: number;
}

export const inspectParameters = {
  type: 'object',
  description:
    'Instead of executing, list callable tools by query or read one exact name. Optional JSON pointer into parameters. Use stored=true to list live store keys or inspect the shape of one stored name instead. Continue with revision and nextOffset as offset.',
  properties: {
    stored: { type: 'boolean' },
    name: { type: 'string', minLength: 1 },
    query: { type: 'string', maxLength: 500 },
    pointer: { type: 'string' },
    revision: { type: 'string' },
    offset: { type: 'integer', minimum: 0 },
    limit: { type: 'integer', minimum: 1, maximum: 50 },
  },
};

function parameterNames(schema: unknown) {
  if (!schema || typeof schema !== 'object' || !('properties' in schema)) return [];
  const fields = schema.properties;
  return fields && typeof fields === 'object' ? Object.keys(fields) : [];
}

export function inspectProgramTools(
  tools: ExtensionToolContext['tools'],
  names: ReadonlySet<string>,
  signatures: Readonly<Record<string, string>>,
  request: ProgramLookup,
  budget: CatalogBudget,
) {
  const available = tools.filter((tool) => names.has(tool.name));
  const { name, query } = request;
  if (name) {
    const tool = available.find((tool) => tool.name === name);
    if (!tool)
      throw new Error(
        'No callable tool by this name. Load deferred connectors through tool_search.',
      );
    const definition = {
      name,
      description: tool.description,
      parameters: tool.parameters,
      ...(Object.hasOwn(signatures, name) && { returns: signatures[name] }),
    };
    return definitionPage(definition, request, budget);
  }
  if (request.pointer !== undefined || request.revision)
    throw new Error('Use pointer or revision with an exact name.');
  const matches = catalogSearch(
    available.map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: parameterNames(tool.parameters),
    })),
    query,
  );
  return catalogPage(matches, request, budget, (item) => ({
    name: item.name,
    ...catalogDescription(item.description, budget),
    arguments: item.parameters.slice(0, 12),
    ...(item.parameters.length > 12 && { argumentCount: item.parameters.length }),
  }));
}

const priorities = [
  'tool_search',
  'read',
  'grep',
  'find',
  'command',
  'edit',
  'write',
  'ls',
  'recall_output',
  'task_output',
  'nisyro',
];

export function boundedProgramCatalog(
  entries: readonly { name: string; signature: string }[],
  complete: string,
  model?: CatalogModel,
) {
  const window = model?.contextWindow ?? Infinity;
  const count = (text: string) => estimateTokens(text, model?.id);
  const budget = Math.min(6000, Math.max(384, Math.floor(window * 0.06)));
  if (count(complete) <= budget) return complete;
  const header =
    'Current run_code tools. Use bindings only inside run_code. For missing signatures use run_code with inspect:{name} instead of code. Search all callable names and arguments with inspect:{query}.';
  const footer = entries.some((entry) => entry.name === 'tool_search')
    ? 'Load deferred connectors with tools.tool_search({query}) before tools.NAME.'
    : '';
  const lines = new Map<string, string>();
  let remaining = budget - count(header) - count(footer) - 48;
  const ranked = entries
    .map((entry) => {
      const rank = priorities.indexOf(entry.name);
      return { ...entry, rank: rank < 0 ? priorities.length : rank };
    })
    .sort((a, b) => a.rank - b.rank);
  for (const entry of ranked) {
    const label = 'tools[' + JSON.stringify(entry.name) + ']';
    const cost = count(label) + 1;
    if (cost > remaining) continue;
    remaining -= cost;
    lines.set(entry.name, label);
  }
  for (const { name, signature } of ranked) {
    const label = lines.get(name);
    if (!label) continue;
    const cost = count(signature) - count(label);
    if (cost > remaining) continue;
    remaining -= cost;
    lines.set(name, signature);
  }
  const omitted = entries.length - lines.size;
  return [
    header,
    ...entries.flatMap(({ name }) => lines.get(name) ?? []),
    ...(omitted ? [omitted + ' more bindings available via inspect.'] : []),
    footer,
  ]
    .filter(Boolean)
    .join('\n');
}
