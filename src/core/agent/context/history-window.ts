import type { AgentMessage } from '@earendil-works/pi-agent-core';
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
  messages: AgentMessage[],
  inputLimit: number,
  estimate: Estimate,
  resolveSystem: SystemResolver,
) {
  const systems: Extract<AgentMessage, { role: 'system' }>[] = [];
  const candidates: Candidate[] = [];
  const latest = messages.findLastIndex(
    (message) => message.role === 'assistant' || message.role === 'user',
  );
  let tokens = 0;
  for (const [index, message] of messages.entries()) {
    if (message.role === 'system') {
      systems.push(message);
      continue;
    }
    const size = estimate(message);
    tokens += size;
    if (index >= latest || size < 256 || message.role !== 'toolResult' || message.isError) continue;
    if (!hasResultHistory(message.toolName) && message.toolName !== 'recall_output') continue;
    if (!message.content.some((block) => block.type === 'text' && block.text.length)) continue;
    candidates.push({ index, message, tokens: size });
  }
  if (systems.length) {
    const system = resolveSystem(systems);
    if (system) tokens += estimate(system);
  }
  if (tokens <= inputLimit || !candidates.length) return { messages, tokens };
  const target = inputLimit - Math.min(4096, Math.ceil(inputLimit / 8));
  let fitted: AgentMessage[] | undefined;
  for (const candidate of candidates) {
    const { index, message } = candidate;
    const preview = shortenedResult(message, 512);
    const saved = candidate.tokens - estimate(preview);
    if (saved <= 0) continue;
    fitted ??= messages.slice();
    fitted[index] = preview;
    tokens -= saved;
    if (tokens <= target) break;
  }
  return { messages: fitted ?? messages, tokens };
}
