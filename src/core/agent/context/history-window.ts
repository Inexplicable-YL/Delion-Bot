import { resultIssues } from './result-issues';
import { consolidateUpdates } from './control-window';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { isMissingToolResult } from '../session/repair';
import { hasResultHistory } from './result-history';
import { shortenedResult } from './result-budget';

type Estimate = (message: AgentMessage) => number;
type SystemResolver = typeof import('@earendil-works/pi-ai').getCurrentSystemMessage;

type Candidate = {
  index: number;
  message: Extract<AgentMessage, { role: 'toolResult' }>;
  tokens: number;
};

export function fitHistoryWindow(
  history: AgentMessage[],
  inputLimit: number,
  estimate: Estimate,
  resolveSystem: SystemResolver,
  previousRewrite?: AgentMessage,
) {
  const { messages, rewrittenAt } = consolidateUpdates(history, inputLimit, previousRewrite);
  const systems = messages.filter((message) => message.role === 'system');
  const system = systems.length ? resolveSystem(systems) : undefined;
  let tokens = system ? estimate(system) : 0;
  const target = inputLimit - Math.min(4096, Math.ceil(inputLimit / 8));
  const successes: Candidate[] = [];
  const failures: Candidate[] = [];
  let consumed = 0;
  let failed = 0;
  let older = 0;
  let fitted: AgentMessage[] | undefined;
  let rewrite = rewrittenAt ? messages.lastIndexOf(rewrittenAt) : -1;
  let position = 0;
  let measuredThrough = -1;
  const shrink = (candidate: Candidate, bytes: number) => {
    const preview = shortenedResult(candidate.message, bytes);
    const saved = candidate.tokens - estimate(preview);
    if (saved <= 0) return;
    fitted ??= messages.slice();
    fitted[candidate.index] = preview;
    if (candidate.index < measuredThrough) rewrite = Math.max(rewrite, position);
    tokens -= saved;
  };
  for (const [index, message] of messages.entries()) {
    if (message.role === 'system') continue;
    if (
      message.role === 'assistant' &&
      message.stopReason !== 'aborted' &&
      message.stopReason !== 'error'
    )
      measuredThrough = index;
    const size = estimate(message);
    tokens += size;
    if (message.role === 'assistant' || message.role === 'user') older = successes.length;
    if (
      message.role === 'toolResult' &&
      size >= 256 &&
      !isMissingToolResult(message) &&
      (hasResultHistory(message.toolName) || message.toolName === 'recall_output') &&
      message.content.some((block) => block.type === 'text' && block.text.length)
    ) {
      const queue = resultIssues(message) ? failures : successes;
      queue.push({ index, message, tokens: size });
    }
    if (tokens <= inputLimit) continue;
    position = index;
    while (tokens > target && consumed < older) shrink(successes[consumed++]!, 512);
    if (tokens <= inputLimit) continue;
    while (tokens > target && consumed < successes.length) shrink(successes[consumed++]!, 512);
    if (tokens <= inputLimit) continue;
    while (tokens > target && failed < failures.length) shrink(failures[failed++]!, 1024);
  }
  const result = fitted ?? messages;
  return { messages: result, tokens, rewrittenAt: result[rewrite] };
}
