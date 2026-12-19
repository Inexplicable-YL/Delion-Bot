import { createHash } from 'node:crypto';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { z } from 'zod';
import { estimateTokens } from './connector-tokens';

export const connectorDefinition = (tool: ToolDefinition) => ({
  name: tool.name,
  server: tool.namespace?.name ?? '',
  description: tool.description,
  parameters: tool.parameters,
});

const connectorSearchDetails = z.object({
  connectorSchemas: z.array(
    z.object({
      name: z.string(),
      digest: z.string(),
      nextSchemaOffset: z.number().int().positive().optional(),
    }),
  ),
});

export type ConnectorSchemaRecord = z.infer<
  typeof connectorSearchDetails
>['connectorSchemas'][number];

export function connectorRecords(details: unknown) {
  return connectorSearchDetails.safeParse(details).data?.connectorSchemas ?? [];
}

export function connectorDigest(tool: ToolDefinition) {
  return createHash('sha256')
    .update(JSON.stringify(connectorDefinition(tool)))
    .digest('hex');
}

export function connectorResults(
  matches: readonly ToolDefinition[],
  offset: number,
  limit: number,
  tokenBudget: number,
) {
  const tools: ReturnType<typeof connectorDefinition>[] = [];
  let remaining = tokenBudget - 128;
  for (const tool of matches.slice(offset, offset + limit)) {
    const item = connectorDefinition(tool);
    const json = JSON.stringify(item);
    const cost = estimateTokens(json) + 1;
    if (cost > remaining) {
      if (!tools.length) return { tools, oversized: { name: tool.name, json } };
      break;
    }
    remaining -= cost;
    tools.push(item);
  }
  const next = offset + tools.length;
  return { tools, nextOffset: next < matches.length ? next : undefined };
}

export function schemaFragment(json: string, offset: number, budget: number) {
  let low = offset + 1;
  let high = Math.min(json.length, offset + budget * 4);
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (estimateTokens(JSON.stringify(json.slice(offset, middle))) <= budget) low = middle;
    else high = middle - 1;
  }
  if (low < json.length && /[\ud800-\udbff]/.test(json[low - 1]!)) low--;
  return { text: json.slice(offset, low), next: low < json.length ? low : undefined };
}
