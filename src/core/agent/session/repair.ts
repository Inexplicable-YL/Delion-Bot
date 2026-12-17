import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { SessionManager } from '@earendil-works/pi-coding-agent';

const OUTCOME_UNKNOWN =
  'The tool call was interrupted before its result was recorded, so its outcome is unknown. Retry only if the operation is read-only or idempotent; if it may have changed something, verify the current state first.';

export function removeOrphanToolResults(messages: AgentMessage[]): AgentMessage[] {
  const liveCalls = new Set<string>();
  const kept: AgentMessage[] = [];
  for (const message of messages) {
    if (message.role === 'assistant') {
      if (message.stopReason !== 'error' && message.stopReason !== 'aborted')
        for (const block of message.content) if (block.type === 'toolCall') liveCalls.add(block.id);
      kept.push(message);
    } else if (message.role === 'toolResult') {
      if (liveCalls.has(message.toolCallId)) kept.push(message);
    } else kept.push(message);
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
  if (entry.message.stopReason === 'error' || entry.message.stopReason === 'aborted') return;
  const calls = entry.message.content.flatMap((block) =>
    block.type === 'toolCall' ? [{ id: block.id, name: block.name }] : [],
  );
  if (!calls.length) return;
  const tail = branch.slice(index + 1);
  if (tail.some((item) => item.type === 'message' && item.message.role !== 'toolResult')) return;
  const answered = new Set(
    tail.flatMap((item) =>
      item.type === 'message' && item.message.role === 'toolResult'
        ? [item.message.toolCallId]
        : [],
    ),
  );
  for (const { id, name } of calls) {
    if (answered.has(id)) continue;
    manager.appendMessage({
      role: 'toolResult',
      toolCallId: id,
      toolName: name,
      content: [{ type: 'text', text: OUTCOME_UNKNOWN }],
      isError: true,
      timestamp: Date.now(),
    });
  }
}
