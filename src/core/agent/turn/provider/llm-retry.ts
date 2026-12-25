import { setTimeout as delay } from 'node:timers/promises';
import { channel } from 'node:diagnostics_channel';
import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai';
import { classifyLLMError } from './llm-error-classifier';
import { failedReply } from './llm-stream-timeout';
import type { StreamFn } from './request';
import { OutputBoundary } from '../execution/output';
interface RetryOptions {
  scope: 'title' | 'memory';
  sessionId: string;
  turnId: string;
  policy: {
    maxRetries: number;
    baseDelayMs?: number;
    maxDelayMs?: number;
    maxRetryElapsedMs?: number;
  };
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  onCallSettled?: (result: { attempts: number; reason: string }) => void;
}
const attempts = channel('nisyro.agent.auxiliary.attempt');
const transient = new Set([
  'network',
  'timeout',
  'server_error',
  'overloaded',
  'rate_limited',
  'tpm_rate_limited',
]);
export function withLLMRetry(send: StreamFn, config: RetryOptions): StreamFn {
  return (model, context, options) => {
    const result = createAssistantMessageEventStream();
    const start = performance.now();
    const policy = config.policy;
    let count = 0;
    let finished = false;
    let started = false;
    function settle(reply: AssistantMessage) {
      if (finished) return;
      finished = true;
      const reason = reply.stopReason;
      try {
        config.onCallSettled?.({ attempts: count, reason });
      } finally {
        if (reason === 'stop' || reason === 'toolUse' || reason === 'length')
          result.push({ type: 'done', message: reply, reason });
        else
          result.push({
            type: 'error',
            reason: reason === 'aborted' ? 'aborted' : 'error',
            error: reply,
          });
        result.end(reply);
      }
    }
    async function run() {
      for (;;) {
        options?.signal?.throwIfAborted();
        count++;
        let committed = false;
        let message: AssistantMessage | undefined;
        const gate = new OutputBoundary();
        const source = await send(model, context, { ...options, maxRetries: 0 });
        for await (const event of source) {
          gate.accept(event);
          if (event.type === 'error') {
            message = event.error;
            break;
          }
          if (event.type === 'done') {
            message = event.message;
            break;
          }
          if (event.type === 'start') {
            if (started) continue;
            started = true;
          } else committed = true;
          result.push(event);
        }
        if (!message) {
          message = await source.result();
          gate.finish(message);
        }
        const kind = classifyLLMError(message.errorMessage ?? '');
        const elapsed = performance.now() - start;
        const ms = Math.min(
          policy.maxDelayMs ?? 2000,
          (policy.baseDelayMs ?? 500) * 2 ** (count - 1),
        );
        const retry =
          message.stopReason === 'error' &&
          !committed &&
          !message.content.length &&
          transient.has(kind) &&
          count <= Math.min(4, policy.maxRetries) &&
          elapsed + ms <= (policy.maxRetryElapsedMs ?? 10000) &&
          !options?.signal?.aborted;
        if (attempts.hasSubscribers)
          attempts.publish({
            scope: config.scope,
            sessionId: config.sessionId,
            turnId: config.turnId,
            attempt: count,
            reason: message.stopReason,
            kind,
            retry,
          });
        if (!retry) {
          settle(message);
          return;
        }
        if (config.sleep) await config.sleep(ms, options?.signal);
        else await delay(ms, undefined, { signal: options?.signal });
      }
    }
    void run().catch((cause: unknown) =>
      settle(
        failedReply(
          model,
          cause instanceof Error ? cause.message : 'Request failed',
          !!options?.signal?.aborted,
        ),
      ),
    );
    return result;
  };
}
