import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { SessionManager } from '@earendil-works/pi-coding-agent';

const OUTCOME_UNKNOWN =
  'The tool call was interrupted before its result was recorded, so its outcome is unknown. Retry only if the operation is read-only or idempotent; if it may have changed something, verify the current state first.';

export function removeOrphanToolResults(messages: AgentMessage[]): AgentMessage[] {
  const liveCalls = new Map<string, string>();
  const kept: AgentMessage[] = [];
  for (const message of messages) {
    if (message.role === 'assistant') {
      liveCalls.clear();
      if (message.stopReason !== 'error' && message.stopReason !== 'aborted')
        for (const block of message.content)
          if (block.type === 'toolCall') liveCalls.set(block.id, block.name);
      kept.push(message);
    } else if (message.role === 'toolResult') {
      if (liveCalls.get(message.toolCallId) !== message.toolName) continue;
      liveCalls.delete(message.toolCallId);
      kept.push(message);
    } else {
      if (
        message.role === 'user' ||
        message.role === 'compactionSummary' ||
        message.role === 'branchSummary'
      )
        liveCalls.clear();
      kept.push(message);
    }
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
  const answered = new Map(
    tail.flatMap((item) =>
      item.type === 'message' && item.message.role === 'toolResult'
        ? [[item.message.toolCallId, item.message.toolName] as const]
        : [],
    ),
  );
  for (const { id, name } of calls) {
    if (answered.get(id) === name) continue;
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
