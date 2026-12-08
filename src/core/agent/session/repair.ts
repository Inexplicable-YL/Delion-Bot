import type { SessionManager } from '@earendil-works/pi-coding-agent';

const OUTCOME_UNKNOWN =
  'The tool call was interrupted before its result was recorded, so its outcome is unknown. Retry only if the operation is read-only or idempotent; if it may have changed something, verify the current state first.';

export function repairDanglingToolResults(manager: SessionManager): void {
  const branch = manager.getBranch();
  const index = branch.findLastIndex(
    (entry) => entry.type === 'message' && entry.message.role === 'assistant',
  );
  const entry = branch[index];
  if (entry?.type !== 'message' || entry.message.role !== 'assistant') return;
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
