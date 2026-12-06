import type { WorkspaceChat } from './agent';

export function isFinalReply(message: WorkspaceChat['messages'][number]): boolean {
  if (
    message.role !== 'assistant' ||
    message.stopped ||
    message.interrupted ||
    message.task ||
    message.extension ||
    message.compacted
  )
    return false;
  const last = message.parts?.findLast((part) =>
    part.type === 'tools' ? part.results.length > 0 : Boolean(part.text.trim()),
  );
  return last ? last.type === 'text' : Boolean(message.content.trim());
}
