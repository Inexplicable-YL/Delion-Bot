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

class ToolBatch {
  readonly pending = new Map<string, string>();

  constructor(message: Assistant) {
    if (message.stopReason === 'error' || message.stopReason === 'aborted') return;
    for (const block of message.content) {
      if (block.type !== 'toolCall' || !block.id || !block.name || this.pending.has(block.id))
        continue;
      this.pending.set(block.id, block.name);
    }
  }

  accept(message: Result) {
    if (this.pending.get(message.toolCallId) !== message.toolName) return false;
    return this.pending.delete(message.toolCallId);
  }
}

export function removeOrphanToolResults(messages: AgentMessage[]): AgentMessage[] {
  let batch: ToolBatch | undefined;
  const kept: AgentMessage[] = [];
  for (const message of messages) {
    if (message.role === 'assistant') batch = new ToolBatch(message);
    else if (message.role === 'toolResult') {
      if (!batch?.accept(message)) continue;
    } else if (
      message.role === 'user' ||
      message.role === 'compactionSummary' ||
      message.role === 'branchSummary'
    )
      batch = undefined;
    kept.push(message);
  }
  return kept.length === messages.length ? messages : kept;
}

export function repairDanglingToolResults(manager: SessionManager): void {
  const branch = manager.getBranch();
  const index = branch.findLastIndex(
    (entry) => entry.type === 'message' && entry.message.role === 'assistant',
  );
  const entry = branch[index];
  if (entry?.type !== 'message' || entry.message.role !== 'assistant') return;
  const batch = new ToolBatch(entry.message);
  if (!batch.pending.size) return;
  for (let i = index + 1; i < branch.length; i++) {
    const item = branch[i]!;
    if (
      item.type === 'compaction' ||
      item.type === 'branch_summary' ||
      item.type === 'context_edit'
    )
      return;
    if (item.type !== 'message') continue;
    if (item.message.role !== 'toolResult') return;
    batch.accept(item.message);
  }
  for (const [id, name] of batch.pending)
    manager.appendMessage(missingResult(id, name, Date.now()));
}
