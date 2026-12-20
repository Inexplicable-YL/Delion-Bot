import { projectionCost } from './text-cost';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { connectorRecords } from '../../capabilities/connector-results';
import { TOOL_SEARCH_TOOL } from '../../capabilities/tool-search';
import { segmentStart } from './request-prefix';

type Result = Extract<AgentMessage, { role: 'toolResult' }>;

interface SchemaPage {
  index: number;
  result: Result;
  tokens: number;
}

interface LoadedPage {
  pages: SchemaPage[];
  names: Set<string>;
}

function schemaPage(result: Result, index: number, modelId?: string) {
  if (result.isError || result.toolName !== TOOL_SEARCH_TOOL) return;
  const records = connectorRecords(result.details);
  if (!records.length) return;
  let tokens = 0;
  for (const block of result.content) {
    if (block.type !== 'text') return;
    tokens += projectionCost(block.text, modelId);
  }
  return { records, page: { result, index, tokens } };
}

function replacement(page: SchemaPage, names: Set<string>) {
  const list = [...names].map((name) => JSON.stringify(name)).join(', ');
  const label =
    '[Older connector definition for ' +
    list +
    ' omitted. Use tool_search by exact name for current parameters.]';
  return { ...page.result, content: [{ type: 'text' as const, text: label }] };
}

export function fitSchemaWindow(messages: AgentMessage[], inputLimit: number, modelId?: string) {
  const budget = Math.max(1024, Math.min(8192, Math.floor(inputLimit / 8)));
  const loaded: LoadedPage[] = [];
  const fragments = new Map<string, SchemaPage[]>();
  let tokens = 0;
  let cursor = 0;
  let rewrite = -1;
  let projected: AgentMessage[] | undefined;
  for (let index = segmentStart(messages); index < messages.length; index++) {
    const message = messages[index]!;
    if (message.role !== 'toolResult') continue;
    const found = schemaPage(message, index, modelId);
    if (!found) continue;
    const { records, page } = found;
    const first = records[0]!;
    const key = first.digest;
    if (first.nextSchemaOffset !== undefined) {
      const pending = fragments.get(key) ?? [];
      pending.push(page);
      fragments.set(key, pending);
      continue;
    }
    const pages = records.length === 1 ? (fragments.get(key) ?? []) : [];
    fragments.delete(key);
    pages.push(page);
    const names = new Set(records.map((record) => record.name));
    loaded.push({ pages, names });
    for (const entry of pages) tokens += entry.tokens;
    if (tokens <= budget) continue;
    const target = Math.floor(budget * 0.75);
    while (cursor < loaded.length - 1 && tokens > target) {
      const older = loaded[cursor++]!;
      const savings = older.pages.reduce((sum, item) => sum + item.tokens, 0);
      const preview = replacement(older.pages[0]!, older.names);
      const cost =
        projectionCost(preview.content[0]!.text, modelId) +
        (older.pages.length - 1) * projectionCost('...', modelId);
      if (cost >= savings) continue;
      for (const [part, entry] of older.pages.entries()) {
        projected ??= messages.slice();
        projected[entry.index] = part
          ? { ...entry.result, content: [{ type: 'text', text: '...' }] }
          : preview;
        rewrite = index;
      }
      tokens -= savings - cost;
    }
  }
  return { messages: projected ?? messages, rewrite };
}
