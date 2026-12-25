import { ownerOf } from '../agent/turn/assembly/capabilities/ownership';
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
    .update(JSON.stringify([ownerOf(tool).key, connectorDefinition(tool)]))
    .digest('hex');
}

export function connectorResults(
  matches: readonly ToolDefinition[],
  offset: number,
  limit: number,
  tokenBudget: number,
  modelId?: string,
) {
  const tools: ReturnType<typeof connectorDefinition>[] = [];
  let remaining = tokenBudget - 128;
  for (const tool of matches.slice(offset, offset + limit)) {
    const item = connectorDefinition(tool);
    const json = JSON.stringify(item);
    const cost = estimateTokens(json, modelId) + 1;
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

export function schemaFragment(json: string, offset: number, budget: number, modelId?: string) {
  let next = offset;
  let low = offset + 1;
  let high = Math.min(json.length, offset + budget * 12);
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const end =
      middle < json.length && /[\ud800-\udbff]/.test(json[middle - 1]!) ? middle - 1 : middle;
    if (estimateTokens(JSON.stringify(json.slice(offset, end)), modelId) <= budget) {
      next = end;
      low = middle + 1;
    } else high = end - 1;
  }
  return { text: json.slice(offset, next), next: next < json.length ? next : undefined };
}
