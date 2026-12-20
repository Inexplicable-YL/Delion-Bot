import { z } from 'zod';
import type { Command, CommandDomain } from '../commands';
import { catalogSearch } from './search';
import { type CatalogBudget, catalogDescription, catalogPage, definitionPage } from './definition';

const requestSchema = z.object({
  view: z.enum(['domains', 'summary', 'schema']).default('summary'),
  command: z.string().optional(),
  domain: z.string().optional(),
  query: z.string().max(500).optional(),
  offset: z.int().nonnegative().default(0),
  limit: z.int().min(1).max(50).default(20),
  revision: z.string().optional(),
  pointer: z.string().optional(),
  effect: z
    .enum(['read', 'write', 'restrictedWrite', 'prepareTemporaryFiles', 'releaseTemporaryFiles'])
    .optional(),
});

function commandSchema(command: Command) {
  return z.toJSONSchema(command.schema, { io: 'input' });
}

interface CommandEntry {
  name: string;
  group: string;
  command: Command;
  description: string;
  parameters: string[];
  required: string[];
}

function domainOverview(
  domains: readonly CommandDomain[],
  candidates: readonly CommandEntry[],
  budget: CatalogBudget,
) {
  const grouped = new Map<string, CommandEntry[]>();
  for (const candidate of candidates) {
    const same = grouped.get(candidate.group) ?? [];
    same.push(candidate);
    grouped.set(candidate.group, same);
  }
  return domains.flatMap((domain) => {
    const entries = grouped.get(domain.name);
    if (!entries) return [];
    const counts = new Map<string, number>();
    for (const { command } of entries)
      counts.set(command.effect, (counts.get(command.effect) ?? 0) + 1);
    return [
      {
        domain: domain.name,
        ...catalogDescription(domain.description, budget),
        commands: entries.length,
        effects: Object.fromEntries(counts),
        ...(domain.skill && { skill: domain.skill.name }),
      },
    ];
  });
}

export function commandHelp(
  domains: readonly CommandDomain[],
  commands: ReadonlyMap<string, Command>,
  input: unknown,
  budget: CatalogBudget,
) {
  const request = requestSchema.parse(input);
  const { domain, view, query, effect, command: exact } = request;
  if (view === 'schema' && !exact) throw new Error('Use input.command to select one command.');
  if (view !== 'schema' && (request.pointer !== undefined || request.revision))
    throw new Error('Use pointer or revision only with view schema.');
  const candidates: CommandEntry[] = [];
  for (const group of domains) {
    if (domain !== undefined && domain !== group.name) continue;
    for (const [name, command] of Object.entries(group.commands)) {
      if (commands.get(name) !== command) continue;
      if (effect && command.effect !== effect) continue;
      if (exact !== undefined && exact !== name) continue;
      if (view === 'schema') {
        const definition = {
          name,
          description: command.description,
          effect: command.effect,
          parameters: commandSchema(command),
        };
        return { view, ...definitionPage(definition, request, budget) };
      }
      const schema = view === 'summary' || query ? commandSchema(command) : undefined;
      const parameters = Object.keys(schema?.properties ?? {});
      const required = schema?.required ?? [];
      candidates.push({
        name,
        group: group.name,
        command,
        description: command.description,
        parameters,
        required,
      });
    }
  }
  if (view === 'schema') throw new Error('No enabled command with this name and filters.');
  const matches = catalogSearch(candidates, query);
  if (view === 'domains') {
    const rows = domainOverview(domains, matches, budget);
    return { view, ...catalogPage(rows, request, budget, (row) => row) };
  }
  return {
    view,
    ...catalogPage(matches, request, budget, (row) => ({
      name: row.name,
      domain: row.group,
      effect: row.command.effect,
      ...catalogDescription(row.description, budget),
      required: row.required,
      parameterCount: row.parameters.length,
    })),
  };
}

export function pagedCommandHelp(input: unknown) {
  return (
    !!input &&
    typeof input === 'object' &&
    ('view' in input ||
      'domain' in input ||
      'query' in input ||
      'limit' in input ||
      'offset' in input ||
      'pointer' in input ||
      'effect' in input)
  );
}
