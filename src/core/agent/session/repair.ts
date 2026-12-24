import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { SessionManager } from '@earendil-works/pi-coding-agent';

const OUTCOME_UNKNOWN =
  'The tool call was interrupted before its result was recorded, so its outcome is unknown. Retry only if the operation is read-only or idempotent; if it may have changed something, verify the current state first.';

type Assistant = Extract<AgentMessage, { role: 'assistant' }>;
type Result = Extract<AgentMessage, { role: 'toolResult' }>;

function missingResult(id: string, name: string, timestamp: number): Result {
  return {
    role: 'toolResult',
    toolCallId: id,
    toolName: name,
    content: [{ type: 'text', text: OUTCOME_UNKNOWN }],
    details: { outcomeUnknown: true },
    isError: true,
    timestamp,
  };
}

export function isMissingToolResult(message: Result) {
  const details = message.details as { outcomeUnknown?: boolean } | undefined;
  return message.isError && details?.outcomeUnknown === true;
}

type Call = Extract<Assistant['content'][number], { type: 'toolCall' }>;

export class ToolBatch {
  readonly pending = new Map<string, Call>();

  constructor(message: Assistant) {
    if (message.stopReason === 'error' || message.stopReason === 'aborted') return;
    for (const block of message.content ?? []) {
      if (block.type !== 'toolCall' || !block.id || !block.name || this.pending.has(block.id))
        continue;
      this.pending.set(block.id, block);
    }
  }

  accept(message: Result) {
    if (this.pending.get(message.toolCallId)?.name !== message.toolName) return false;
    return this.pending.delete(message.toolCallId);
  }
}

export function replayToolHistory(
  messages: AgentMessage[],
  purpose: 'request' | 'summary' = 'request',
): AgentMessage[] {
  const replay: AgentMessage[] = [];
  let changed = false;
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index]!;
    if (message.role === 'toolResult') {
      if (purpose === 'summary') replay.push(message);
      else changed = true;
      continue;
    }
    if (
      message.role !== 'assistant' ||
      message.stopReason === 'error' ||
      message.stopReason === 'aborted'
    ) {
      replay.push(message);
      continue;
    }
    const batch = new ToolBatch(message);
    const calls = new Set<string>();
    const blocks = message.content ?? [];
    const content = blocks.filter((block) => {
      if (block.type !== 'toolCall') return true;
      if (!batch.pending.has(block.id) || calls.has(block.id) || !block.name) return false;
      calls.add(block.id);
      return true;
    });
    if (content.length === blocks.length) replay.push(message);
    else {
      changed = true;
      if (content.length) replay.push({ ...message, content });
    }
    if (!batch.pending.size) continue;
    const deferred: AgentMessage[] = [];
    while (index + 1 < messages.length) {
      const next = messages[index + 1]!;
      if (next.role === 'toolResult') {
        if (batch.accept(next)) {
          if (deferred.length) changed = true;
          replay.push(next);
        } else changed = true;
      } else if (next.role === 'custom' || next.role === 'system') deferred.push(next);
      else break;
      index++;
    }
    for (const { id, name } of batch.pending.values()) {
      changed = true;
      replay.push(missingResult(id, name, message.timestamp));
    }
    replay.push(...deferred);
  }
  return changed ? replay : messages;
}

export function repairDanglingToolResults(manager: SessionManager): number {
  const branch = manager.getBranch();
  const index = branch.findLastIndex(
    (entry) => entry.type === 'message' && entry.message.role === 'assistant',
  );
  const entry = branch[index];
  if (entry?.type !== 'message' || entry.message.role !== 'assistant') return 0;
  const batch = new ToolBatch(entry.message);
  if (!batch.pending.size) return 0;
  for (let i = index + 1; i < branch.length; i++) {
    const item = branch[i]!;
    if (
      item.type === 'compaction' ||
      item.type === 'branch_summary' ||
      item.type === 'context_edit'
    )
      return 0;
    if (item.type !== 'message') continue;
    if (item.message.role !== 'toolResult') return 0;
    batch.accept(item.message);
  }
  for (const { id, name } of batch.pending.values())
    manager.appendMessage(missingResult(id, name, Date.now()));
  return batch.pending.size;
}
