import { withLLMStreamTimeouts } from './llm-stream-timeout';
import { randomUUID } from 'node:crypto';
import { withLLMRetry } from './llm-retry';
import type { StreamFn } from './request';
export async function completeAuxiliary(
  scope: 'title' | 'memory',
  send: StreamFn,
  ...[model, context, options]: Parameters<StreamFn>
) {
  const id = randomUUID();
  const ms = options?.timeoutMs ?? 30000;
  const timed = withLLMStreamTimeouts(send, { firstEventTimeoutMs: ms, idleTimeoutMs: ms });
  const complete = withLLMRetry(timed, {
    sessionId: id,
    turnId: id,
    scope,
    policy: { maxRetries: 1, baseDelayMs: 500, maxDelayMs: 2000, maxRetryElapsedMs: 10_000 },
  });
  const source = await complete(model, context, options);
  for await (const event of source) {
    if (event.type === 'done') return event.message;
    if (event.type === 'error') return event.error;
  }
  return source.result();
}
