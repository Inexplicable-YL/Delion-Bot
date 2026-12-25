import { setTimeout as delay } from 'node:timers/promises';
import { channel } from 'node:diagnostics_channel';
import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai';
import { classifyLLMError } from './llm-error-classifier';
import { decideResend } from './resend';
import type { ProviderResponse } from '@earendil-works/pi-ai';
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
        let response: ProviderResponse | undefined;
        const source = await send(model, context, {
          ...options,
          maxRetries: 0,
          onResponse: (value, route) => {
            response = value;
            return options?.onResponse?.(value, route);
          },
        });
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
        const decision = decideResend({
          policy,
          count,
          elapsed,
          committed,
          message,
          response,
          cancelled: options?.signal?.aborted === true,
        });
        const retry = decision.action === 'retry';
        if (attempts.hasSubscribers)
          attempts.publish({
            scope: config.scope,
            sessionId: config.sessionId,
            turnId: config.turnId,
            attempt: count,
            reason: message.stopReason,
            kind,
            retry,
            decision,
          });
        if (decision.action !== 'retry') {
          settle(message);
          return;
        }
        const ms = decision.delayMs;
        if (config.sleep) await config.sleep(ms, options?.signal);
        else await delay(ms, undefined, { signal: options?.signal });
        if (performance.now() - start > (policy.maxRetryElapsedMs ?? 10000)) {
          settle(message);
          return;
        }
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
