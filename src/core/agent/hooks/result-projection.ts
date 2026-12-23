import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { SessionEntry, SessionManager } from '@earendil-works/pi-coding-agent';
import { replacementSchema } from './replacement';
import { z } from 'zod';

const entryType = 'nisyro-hook-tool-result';
const projectionSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  context: z.string().optional(),
  result: replacementSchema.optional(),
});
type ToolProjection = z.output<typeof projectionSchema>;
type Result = Extract<AgentMessage, { role: 'toolResult' }>;

export function saveResultProjection(
  manager: Pick<SessionManager, 'appendCustomEntry'>,
  projection: ToolProjection,
) {
  manager.appendCustomEntry(entryType, projection);
}

function key(message: Result) {
  return JSON.stringify([message.toolName, message.toolCallId, message.timestamp]);
}

function projections(branch: readonly SessionEntry[]) {
  const pending = new Map<string, ToolProjection>();
  const finalized = new Map<string, ToolProjection>();
  for (const entry of branch) {
    if (entry.type === 'custom' && entry.customType === entryType) {
      const parsed = projectionSchema.safeParse(entry.data);
      if (parsed.success) pending.set(parsed.data.id, parsed.data);
      continue;
    }
    if (entry.type === 'compaction') pending.clear();
    if (entry.type !== 'message') continue;
    const message = entry.message;
    if (message.role === 'assistant' || message.role === 'user') {
      pending.clear();
      continue;
    }
    if (message.role !== 'toolResult') continue;
    const patch = pending.get(message.toolCallId);
    if (!patch || patch.name !== message.toolName) continue;
    pending.delete(message.toolCallId);
    finalized.set(key(message), patch);
  }
  return finalized;
}

function render(message: Result, patch: ToolProjection): Result {
  const result = { ...message, content: [...message.content] };
  if (patch.result !== undefined) {
    result.content = [...patch.result];
    delete result.nestedCalls;
    delete result.details;
  }
  if (patch.context) result.content.push({ type: 'text', text: patch.context });
  return result;
}

export function hookModelHistory(messages: AgentMessage[], branch: readonly SessionEntry[]) {
  if (!branch.some((entry) => entry.type === 'custom' && entry.customType === entryType))
    return messages;
  const byResult = projections(branch);
  if (!byResult.size) return messages;
  return messages.map((message) => {
    if (message.role !== 'toolResult') return message;
    const patch = byResult.get(key(message));
    return patch ? render(message, patch) : message;
  });
}
