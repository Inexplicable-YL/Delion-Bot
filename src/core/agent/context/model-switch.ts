import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { isMissingToolResult } from '../session/repair';
import { segmentStart } from './request-prefix';
import { shortenedResult } from './result-budget';
import { hasResultHistory } from './result-history';
import { resultIssues } from './result-issues';

type Assistant = Extract<AgentMessage, { role: 'assistant' }>;
export type ModelIdentity = { id: string; provider: string; api?: string };

export function sameModel(message: Assistant, model: ModelIdentity) {
  return (
    message.model === model.id &&
    message.provider === model.provider &&
    (!model.api || message.api === model.api)
  );
}

type Candidate = {
  index: number;
  round: number;
  tokens: number;
  result: Extract<AgentMessage, { role: 'toolResult' }>;
};

export function projectPreviousModel(
  messages: AgentMessage[],
  model: ModelIdentity,
  inputLimit: number,
  estimate: (message: AgentMessage) => number,
) {
  const start = segmentStart(messages);
  let last = -1;
  for (let i = messages.length - 1; i >= start; i--) {
    const message = messages[i]!;
    if (
      message.role !== 'assistant' ||
      message.stopReason === 'error' ||
      message.stopReason === 'aborted'
    )
      continue;
    if (!sameModel(message, model)) {
      last = i;
      break;
    }
  }
  if (last < 0 || inputLimit <= 0) return messages;
  while (messages[last + 1]?.role === 'toolResult') last++;
  let tokens = 0;
  let round = 0;
  const candidates: Candidate[] = [];
  for (let index = start; index <= last; index++) {
    const message = messages[index]!;
    if (message.role === 'assistant') {
      if (message.stopReason === 'error' || message.stopReason === 'aborted') continue;
      if (
        message.content.some(
          (block) =>
            (block.type === 'thinking' && block.thinkingSignature) ||
            (block.type === 'toolCall' && block.thoughtSignature),
        )
      )
        return messages;
      if (message.content.some((block) => block.type === 'toolCall')) round++;
      tokens += estimate(message);
      continue;
    }
    if (message.role !== 'toolResult') continue;
    const size = estimate(message);
    tokens += size;
    if (size < 256 || isMissingToolResult(message) || !hasResultHistory(message.toolName)) continue;
    candidates.push({ index, round, tokens: size, result: message });
  }
  const high = Math.floor(inputLimit * 0.65);
  if (tokens <= high) return messages;
  const target = Math.floor(inputLimit / 2);
  const older: Candidate[] = [];
  const recent: Candidate[] = [];
  const issues: Candidate[] = [];
  for (const item of candidates) {
    if (resultIssues(item.result)) issues.push(item);
    else if (item.round <= round - 5) older.push(item);
    else recent.push(item);
  }
  let projected: AgentMessage[] | undefined;
  for (const group of [older, recent, issues]) {
    if (tokens <= high) break;
    for (const item of group) {
      if (tokens <= target) break;
      const preview = shortenedResult(item.result, group === issues ? 1024 : 512);
      const saved = item.tokens - estimate(preview);
      if (saved <= 0) continue;
      projected ??= messages.slice();
      projected[item.index] = preview;
      tokens -= saved;
    }
  }
  return projected ?? messages;
}
