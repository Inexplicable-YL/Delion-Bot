import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { wrapSystemReminderBlocks } from './system-reminder';

export const OUTPUT_BUDGET_RETRIES = 3;

const OUTPUT_BUDGET_PROMPT =
  'Your previous response spent its whole output budget on reasoning and produced no answer or tool call. Think briefly this time and go straight to the answer or the next tool call.';
const TRUNCATED_TOOL_CALL_PROMPT =
  'Your previous response hit the output limit while writing a tool call, so the call did not run. Continue from the conversation above with a complete, concise next tool call, or give the answer now. Split large writes into smaller calls.';
const EMPTY_REPLY_PROMPT =
  'Your previous response was empty: it contained no text and no tool call. Reply to the user now with a concise answer, or call the tool the task still needs.';

export const EMPTY_REPLY_REMINDER = wrapSystemReminderBlocks([EMPTY_REPLY_PROMPT]);

export type OutputLimitMode = 'reasoning' | 'tool_call';

export type OutputLimitDecision =
  | { kind: 'none' }
  | { kind: 'retry'; attempts: number; mode: OutputLimitMode; prompt: string }
  | { kind: 'exhausted'; attempts: number; mode: OutputLimitMode };

function visibleText(message: Extract<AgentMessage, { role: 'assistant' }>) {
  return message.content.some((block) => block.type === 'text' && block.text.trim().length > 0);
}

export function outputLimitMode(message: AgentMessage | undefined): OutputLimitMode | undefined {
  if (message?.role !== 'assistant' || message.stopReason !== 'length') return;
  if (visibleText(message)) return;
  return message.content.some((block) => block.type === 'toolCall') ? 'tool_call' : 'reasoning';
}

export function reasoningExhausted(message: AgentMessage | undefined) {
  return outputLimitMode(message) === 'reasoning';
}

export function decideOutputLimitRecovery(
  message: AgentMessage | undefined,
  attempts: number,
  maxRetries = OUTPUT_BUDGET_RETRIES,
): OutputLimitDecision {
  const mode = outputLimitMode(message);
  if (!mode) return { kind: 'none' };
  if (attempts >= maxRetries) return { kind: 'exhausted', attempts, mode };
  const prompt = mode === 'tool_call' ? TRUNCATED_TOOL_CALL_PROMPT : OUTPUT_BUDGET_PROMPT;
  return {
    kind: 'retry',
    attempts: attempts + 1,
    mode,
    prompt: wrapSystemReminderBlocks([prompt]),
  };
}

const countedReplies = new Set([
  'anthropic-messages',
  'openai-responses',
  'openai-codex-responses',
]);

export function emptyReplyDisposition(message: AgentMessage | undefined) {
  if (
    message?.role !== 'assistant' ||
    message.stopReason !== 'stop' ||
    message.content.some(
      (block) => block.type === 'toolCall' || (block.type === 'text' && block.text.trim()),
    )
  )
    return;
  const { input, output, cacheRead, cacheWrite } = message.usage;
  return countedReplies.has(message.api) && input + output + cacheRead + cacheWrite > 0
    ? 'final'
    : 'retry';
}

export function emptyReply(message: AgentMessage | undefined) {
  return emptyReplyDisposition(message) === 'retry';
}
