import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { AssistantMessage } from '@earendil-works/pi-ai';

interface QuestionDecision {
  id: string;
  autoAnswer?: string;
}
interface QuestionDetails {
  async?: unknown;
  autoAnswer?: unknown;
}
function decision(id: string, details: unknown): QuestionDecision | undefined {
  if (details === null || details === undefined) return { id };
  if (typeof details !== 'object' || Array.isArray(details)) return { id };
  const { async, autoAnswer } = details as QuestionDetails;
  if (async === true) return;
  if (async !== undefined && async !== false) return { id };
  if (typeof autoAnswer !== 'string' || !autoAnswer.trim() || Buffer.byteLength(autoAnswer) > 65536)
    return { id };
  return { id, autoAnswer };
}
function questionIds(message: AssistantMessage) {
  const ids = new Set<string>();
  const repeated = new Set<string>();
  const seen = new Set<string>();
  for (const part of message.content) {
    if (part.type !== 'toolCall') continue;
    if (seen.has(part.id)) repeated.add(part.id);
    seen.add(part.id);
    if (part.name === 'ask_user' && part.id) ids.add(part.id);
  }
  for (const id of repeated) ids.delete(id);
  return ids;
}
export function waitingQuestion(
  assistant: AgentMessage | undefined,
  messages: readonly AgentMessage[],
): QuestionDecision | undefined {
  if (
    assistant?.role !== 'assistant' ||
    assistant.stopReason === 'error' ||
    assistant.stopReason === 'aborted' ||
    assistant.stopReason === 'length'
  )
    return;
  const ids = questionIds(assistant);
  if (!ids.size) return;
  const resolved = new Map<string, QuestionDecision>();
  const seen = new Set<string>();
  for (let cursor = messages.length - 1; cursor >= 0; cursor--) {
    const message = messages[cursor];
    if (!message) continue;
    if (message.role === 'assistant') {
      if (message !== assistant) {
        const recorded = questionIds(message);
        if (
          message.timestamp !== assistant.timestamp ||
          ids.size !== recorded.size ||
          Array.from(ids).some((id) => !recorded.has(id))
        )
          return;
      }
      break;
    }
    if (message.role === 'user') return;
    if (message.role !== 'toolResult' || !ids.has(message.toolCallId)) continue;
    const id = message.toolCallId;
    if (seen.has(id)) {
      resolved.delete(id);
      continue;
    }
    seen.add(id);
    if (message.toolName !== 'ask_user' || message.isError) continue;
    const result = decision(id, message.details);
    if (result) resolved.set(id, result);
  }
  let pending: QuestionDecision | undefined;
  for (const id of ids) {
    const result = resolved.get(id);
    if (result) pending = result;
  }
  if (!pending) return;
  if (resolved.size > 1) return { id: pending.id };
  return pending;
}
