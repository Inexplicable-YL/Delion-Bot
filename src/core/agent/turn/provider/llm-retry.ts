import { AuxiliaryAttempt } from './auxiliary/attempt';
import { AuxiliaryAccounting } from './auxiliary/accounting';
import { AuxiliaryDeadline } from './auxiliary/deadline';
import { channel } from 'node:diagnostics_channel';
import type { AssistantMessage } from '@earendil-works/pi-ai';
import { classifyLLMError } from './llm-error-classifier';
import { decideResend } from './resend';

import { failedReply, withLLMStreamTimeouts } from './llm-stream-timeout';

import type { StreamFn } from './request';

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
  return async (model, context, options) => {
    const { createAssistantMessageEventStream } = await import('@earendil-works/pi-ai');
    const result = createAssistantMessageEventStream();
    const budget = new AuxiliaryDeadline(options?.signal, options?.timeoutMs, config.policy);
    const accounting = new AuxiliaryAccounting(config);
    const { totalMs, signal, policy } = budget;
    const timed = withLLMStreamTimeouts(send, {
      firstEventTimeoutMs: totalMs,
      idleTimeoutMs: totalMs,
    });
    let current: AuxiliaryAttempt | undefined;
    let count = 0;
    let finished = false;
    let started = false;
    function settle(reply: AssistantMessage) {
      if (finished) return;
      finished = true;
      accounting.finish(reply, budget);
      budget.close();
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
        budget.admit();
        count = accounting.start();
        current = new AuxiliaryAttempt({ model, context, options, timed, budget });
        const outcome = await current.run((event) => {
          if (event.type === 'start') {
            if (started) return;
            started = true;
          }
          result.push(event);
        });
        const { message, response, committed } = outcome;
        const kind = classifyLLMError(message.errorMessage ?? '');
        const elapsed = budget.elapsed;
        const decision = decideResend({
          policy,
          count,
          elapsed,
          committed,
          message,
          response,
          cancelled: signal.aborted,
        });
        accounting.observe(outcome, decision, elapsed);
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
            dispatch: outcome.evidence.dispatch,
          });
        if (decision.action !== 'retry') {
          settle(message);
          return;
        }
        if (!(await budget.pause(decision.delayMs, config.sleep))) {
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
          budget.cancelled,
          current?.interrupted(),
        ),
      ),
    );
    return result;
  };
}
