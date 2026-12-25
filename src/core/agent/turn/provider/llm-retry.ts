import { setTimeout as delay } from 'node:timers/promises';
import { channel } from 'node:diagnostics_channel';
import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai';
import { classifyLLMError } from './llm-error-classifier';
import { decideResend } from './resend';
import type { ProviderResponse } from '@earendil-works/pi-ai';
import { failedReply, withLLMStreamTimeouts, errorResponse } from './llm-stream-timeout';
import { ProviderSource, waitFor } from './source';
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
    const policy = { ...config.policy };
    const timeout = options?.timeoutMs;
    const totalMs =
      timeout && Number.isFinite(timeout) && timeout > 0 ? Math.min(timeout, 2147483647) : 30000;
    const deadline = start + totalMs;
    const controller = new AbortController();
    const signal = options?.signal
      ? AbortSignal.any([options.signal, controller.signal])
      : controller.signal;
    const timer = setTimeout(
      () => controller.abort(new Error('Provider request timed out')),
      totalMs,
    );
    const timed = withLLMStreamTimeouts(send, {
      firstEventTimeoutMs: totalMs,
      idleTimeoutMs: totalMs,
    });
    let count = 0;
    let finished = false;
    let started = false;
    function settle(reply: AssistantMessage) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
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
        signal.throwIfAborted();
        count++;
        let committed = false;
        let message: AssistantMessage | undefined;
        const gate = new OutputBoundary();
        let response: ProviderResponse | undefined;
        const source = new ProviderSource(signal);
        try {
          await source.open(() =>
            timed(model, context, {
              ...options,
              maxRetries: 0,
              signal: source.signal,
              timeoutMs: Math.max(1, Math.floor(deadline - performance.now())),
              onResponse: (value, route) => {
                if (source.signal.aborted) return;
                response = value;
                return options?.onResponse?.(value, route);
              },
            }),
          );
          for (;;) {
            const next = await source.next();
            if (next.done) {
              message = await source.result();
              gate.finish(message);
              break;
            }
            const event = next.value;
            if ('partial' in event) gate.checkPartial(event);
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
              if (event.partial.content.length) committed = true;
              if (started) continue;
              started = true;
            } else committed = true;
            result.push(event);
          }
        } finally {
          source.close();
        }
        response = errorResponse(message) ?? response;
        const kind = classifyLLMError(message.errorMessage ?? '');
        const elapsed = performance.now() - start;
        const decision = decideResend({
          policy: {
            ...policy,
            maxRetryElapsedMs: Math.min(totalMs, policy.maxRetryElapsedMs ?? 10000),
          },
          count,
          elapsed,
          committed,
          message,
          response,
          cancelled: signal.aborted,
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
        if (config.sleep) await waitFor(config.sleep(ms, options?.signal), signal);
        else await delay(ms, undefined, { signal });
        signal.throwIfAborted();
        if (performance.now() - start >= Math.min(totalMs, policy.maxRetryElapsedMs ?? 10000)) {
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
