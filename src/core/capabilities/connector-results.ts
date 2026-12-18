import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { estimateTokens } from './connector-tokens';

const definition = (tool: ToolDefinition) => ({
  name: tool.name,
  server: tool.namespace?.name ?? '',
  description: tool.description,
  parameters: tool.parameters,
});

export function connectorResults(
  matches: readonly ToolDefinition[],
  offset: number,
  limit: number,
  tokenBudget: number,
) {
  const tools: ReturnType<typeof definition>[] = [];
  let remaining = tokenBudget - 128;
  for (const tool of matches.slice(offset, offset + limit)) {
    const item = definition(tool);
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
