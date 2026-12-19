import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { userTurn } from '../journal/operations';
import { isSteeringBoundary } from '../../stream/stream-steering';
import { priorityExcerpt } from '../highlights/excerpt';
import { textExcerpt } from '../result-budget';
import type { fitHistoryWindow } from '../history-window';

type Assistant = Extract<AgentMessage, { role: 'assistant' }>;
type Estimate = (message: AgentMessage) => number;

function completedReplies(history: readonly AgentMessage[]) {
  const replies = new Map<Assistant, string>();
  let turn: string | undefined;
  let latest: Assistant | undefined;
  for (const message of history) {
    if (message.role === 'branchSummary' || message.role === 'compactionSummary') {
      turn = undefined;
      latest = undefined;
      continue;
    }
    if (message.role === 'user') {
      const next = userTurn(message);
      if (
        latest &&
        turn &&
        next &&
        turn !== next &&
        latest.stopReason === 'stop' &&
        latest.content.length &&
        latest.content.every((block) => block.type === 'text' && !block.textSignature)
      )
        replies.set(latest, turn);
      latest = undefined;
      turn = next;
      continue;
    }
    if (message.role === 'assistant' && !isSteeringBoundary(message)) latest = message;
  }
  return replies;
}

function replyExcerpt(assistant: Assistant, turn: string, budget: number) {
  const text = assistant.content
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('\n\n');
  const label =
    '[Earlier reply excerpt. Original text: session_read sessionId=current section=reply turnId=' +
    JSON.stringify(turn) +
    ']\n';
  const remaining = budget - Buffer.byteLength(label);
  if (remaining < 128 || Buffer.byteLength(text) <= budget) return;
  const excerpt = priorityExcerpt(text, 'reply', remaining) ?? textExcerpt(text, remaining);
  return { ...assistant, content: [{ type: 'text' as const, text: label + excerpt }] };
}

type Projection = ReturnType<typeof fitHistoryWindow>;
interface Reply {
  index: number;
  assistant: Assistant;
  turn: string;
}

export function fitEarlierReplies(
  history: readonly AgentMessage[],
  fitted: Projection,
  limit: number,
  estimate: Estimate,
): Projection {
  if (fitted.tokens <= limit) return fitted;
  const replies = completedReplies(history);
  if (!replies.size) return fitted;
  const { messages } = fitted;
  const pending: Reply[] = [];
  let position = 0;
  let available = 0;
  let total = fitted.tokens;
  let rewrittenAt = fitted.rewrittenAt ? messages.lastIndexOf(fitted.rewrittenAt) : -1;
  let output: AgentMessage[] | undefined;
  const budget = Math.min(4096, Math.max(512, Math.floor(limit / 8)));
  const target = limit - Math.min(2048, Math.floor(limit / 10));
  for (const message of messages) if (message.role !== 'system') total -= estimate(message);
  for (const [index, message] of messages.entries()) {
    if (message.role === 'system') continue;
    if (message.role === 'user') available = pending.length;
    if (message.role === 'assistant') {
      const turn = replies.get(message);
      if (turn) pending.push({ index, assistant: message, turn });
    }
    total += estimate(message);
    if (total <= limit) continue;
    while (position < available && total > target) {
      const candidate = pending[position++]!;
      const replacement = replyExcerpt(candidate.assistant, candidate.turn, budget);
      if (!replacement) continue;
      const saved = estimate(candidate.assistant) - estimate(replacement);
      if (saved <= 0) continue;
      output ??= messages.slice();
      output[candidate.index] = replacement;
      total -= saved;
      rewrittenAt = Math.max(rewrittenAt, index);
    }
  }
  if (!output) return fitted;
  return { messages: output, tokens: total, rewrittenAt: output[rewrittenAt] };
}
