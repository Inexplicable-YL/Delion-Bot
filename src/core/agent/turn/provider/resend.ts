import type { AssistantMessage, ProviderResponse } from '@earendil-works/pi-ai';
import {
  classifyLLMError,
  isLLMMediaContentRejectionMessage,
  isLLMImageLimitMessage,
} from './llm-error-classifier';
import { messageRetryDelayMs, serverRetryDelayMs } from '../../stream/retry-hint';
import { responseHeader } from './timing';
interface Attempt {
  policy: {
    maxRetries: number;
    baseDelayMs?: number;
    maxDelayMs?: number;
    maxRetryElapsedMs?: number;
  };
  count: number;
  elapsed: number;
  committed: boolean;
  cancelled: boolean;
  message: AssistantMessage;
  response?: ProviderResponse;
}
type StopReason =
  | 'cancelled'
  | 'complete'
  | 'committed'
  | 'provider_veto'
  | 'deterministic'
  | 'not_transient'
  | 'attempt_limit'
  | 'deadline'
  | 'delay_limit';
type Decision =
  | { action: 'stop'; reason: StopReason }
  | { action: 'retry'; delayMs: number; source: 'header' | 'message' | 'backoff' };
const retryable = new Set([
  'timeout',
  'network',
  'overloaded',
  'rate_limited',
  'tpm_rate_limited',
  'server_error',
]);
const terminal = new Set([
  'auth',
  'usage_limit',
  'credits_exhausted',
  'bad_request',
  'content_filter',
  'reply_loop',
]);
function bounded(value: number | undefined, fallback: number, ceiling: number) {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.min(Math.floor(value), ceiling);
}
export function decideResend(input: Attempt): Decision {
  const { message, response, policy } = input;
  if (input.cancelled || message.stopReason === 'aborted')
    return { action: 'stop', reason: 'cancelled' };
  if (message.stopReason !== 'error') return { action: 'stop', reason: 'complete' };
  if (input.committed || message.content.length) return { action: 'stop', reason: 'committed' };
  const hint =
    response?.headers && responseHeader(response.headers, 'x-should-retry')?.trim().toLowerCase();
  if (hint === 'false') return { action: 'stop', reason: 'provider_veto' };
  const status = response?.status ?? 0;
  const text = (message.errorMessage ?? '').slice(0, 8192);
  const failure = classifyLLMError(text);
  if (
    terminal.has(failure) ||
    /context[_ -](length|window|limit)|output_limit|invalid model output|too many tokens/i.test(
      text,
    ) ||
    isLLMImageLimitMessage(text) ||
    isLLMMediaContentRejectionMessage(text) ||
    (status >= 400 && status < 500 && ![408, 409, 425, 429].includes(status))
  )
    return { action: 'stop', reason: 'deterministic' };
  const transient =
    [408, 409, 425, 429].includes(status) ||
    (status >= 500 && status < 600) ||
    retryable.has(failure);
  if (!transient && hint !== 'true') return { action: 'stop', reason: 'not_transient' };
  if (input.count > bounded(policy.maxRetries, 0, 4))
    return { action: 'stop', reason: 'attempt_limit' };
  const remaining = bounded(policy.maxRetryElapsedMs, 10000, 120000) - input.elapsed;
  if (remaining <= 0) return { action: 'stop', reason: 'deadline' };
  const cap = bounded(policy.maxDelayMs, 2000, 60000);
  const header = response?.headers
    ? serverRetryDelayMs(status, response.headers, Infinity)
    : undefined;
  const requested = messageRetryDelayMs(text, Infinity);
  const exponential = bounded(policy.baseDelayMs, 500, cap) * 2 ** (input.count - 1);
  const delayMs = header ?? requested ?? Math.min(cap, exponential);
  if (delayMs > cap) return { action: 'stop', reason: 'delay_limit' };
  if (delayMs >= remaining) return { action: 'stop', reason: 'deadline' };
  return {
    action: 'retry',
    delayMs,
    source: header !== undefined ? 'header' : requested !== undefined ? 'message' : 'backoff',
  };
}
