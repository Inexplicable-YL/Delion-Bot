import { snapshotResponse } from './dispatch/response';
import { OutputWriter } from '../execution/output-writer';
import { OutputError } from '../execution/output';
import { ProviderSource } from './source';
import { transportFailure } from './transport-failure';
import type { StreamFn } from './request';
import type { AssistantMessage, Api, Model, ProviderResponse } from '@earendil-works/pi-ai';
const receivedErrors = new WeakMap<AssistantMessage, ProviderResponse>();
export function errorResponse(message: AssistantMessage) {
  return receivedErrors.get(message);
}
export function failedReply(
  model: Model<Api>,
  error: string,
  cancelled: boolean,
  partial?: AssistantMessage,
): AssistantMessage {
  return {
    role: 'assistant',
    timestamp: Date.now(),
    model: model.id,
    api: model.api,
    provider: model.provider,
    content: [],
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    ...partial,
    stopReason: cancelled ? 'aborted' : 'error',
    errorMessage: error,
  };
}

function timeout(value: number | undefined) {
  return value !== undefined && Number.isFinite(value) && value > 0
    ? Math.max(1, Math.min(2147483647, Math.floor(value)))
    : Infinity;
}
class TimeBudget {
  private timer?: NodeJS.Timeout;
  private deadline: number;
  private readonly controller = new AbortController();
  readonly signal: AbortSignal;
  constructor(parent: AbortSignal | undefined, limit: number | undefined) {
    this.deadline = performance.now() + timeout(limit);
    this.signal = parent
      ? AbortSignal.any([this.controller.signal, parent])
      : this.controller.signal;
  }
  arm(ms: number, phase: 'first event' | 'next event' | 'final message') {
    this.clear();
    const remaining = this.deadline - performance.now();
    const silence = timeout(ms);
    const wait = Math.min(remaining, silence);
    if (!Number.isFinite(wait)) return;
    const reason =
      remaining <= silence
        ? 'Provider request timed out'
        : 'Provider timed out waiting for ' + phase;
    const stop = () => this.controller.abort(new Error(reason));
    if (wait <= 0) stop();
    else this.timer = setTimeout(stop, Math.ceil(wait));
  }
  clear() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}
export function withLLMStreamTimeouts(
  send: StreamFn,
  limits: { firstEventTimeoutMs: number; idleTimeoutMs: number },
): StreamFn {
  return async (model, context, options) => {
    const { createAssistantMessageEventStream } = await import('@earendil-works/pi-ai');
    const output = createAssistantMessageEventStream();
    const budget = new TimeBudget(options?.signal, options?.timeoutMs);
    const source = new ProviderSource(budget.signal);
    const writer = new OutputWriter();
    let last: AssistantMessage | undefined;
    let response: ProviderResponse | undefined;
    async function pump() {
      try {
        budget.arm(limits.firstEventTimeoutMs, 'first event');
        await source.open(() =>
          send(model, context, {
            ...options,
            signal: source.signal,
            onResponse: (received, route) => {
              if (source.signal.aborted) return;
              response = snapshotResponse(received);
              return options?.onResponse?.(received, route);
            },
            onProviderStreamEvent: (event, route) => {
              if (source.signal.aborted) return;
              return options?.onProviderStreamEvent?.(event, route);
            },
            onPayload: (payload, route) => {
              if (source.signal.aborted) return;
              return options?.onPayload?.(payload, route);
            },
          }),
        );
        for (;;) {
          const next = await source.next();
          if (next.done) {
            budget.arm(limits.idleTimeoutMs, 'final message');
            const reply = writer.finish(await source.result());
            output.end(reply);
            return;
          }
          const event = writer.accept(next.value);
          output.push(event);
          if (event.type === 'error' || event.type === 'done') return;
          last = event.partial;
          budget.arm(limits.idleTimeoutMs, 'next event');
        }
      } catch (cause) {
        const cancelled = !!options?.signal?.aborted;
        const failure = transportFailure(cause, response);
        const error = failedReply(
          model,
          cancelled ? 'Request cancelled' : failure.message,
          cancelled,
          cause instanceof OutputError ? undefined : last,
        );
        if (failure.response) receivedErrors.set(error, failure.response);
        output.push({ type: 'error', reason: cancelled ? 'aborted' : 'error', error });
      } finally {
        budget.clear();
        source.close();
      }
    }
    void pump();
    return output;
  };
}
