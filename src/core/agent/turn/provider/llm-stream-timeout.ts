import type { StreamFn, AssistantMessageEventStream } from './request';
import type { AssistantMessage, AssistantMessageEvent, Api, Model } from '@earendil-works/pi-ai';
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
export function withLLMStreamTimeouts(
  send: StreamFn,
  limits: { firstEventTimeoutMs: number; idleTimeoutMs: number },
): StreamFn {
  return async (model, context, options) => {
    const controller = new AbortController();
    const signal = options?.signal
      ? AbortSignal.any([controller.signal, options.signal])
      : controller.signal;
    let last: AssistantMessage | undefined;
    let iterator: AsyncIterator<AssistantMessageEvent> | undefined;
    let done = false;
    let settle!: (value: AssistantMessage) => void;
    const final = new Promise<AssistantMessage>((resolve) => {
      settle = resolve;
    });
    const close = (message: AssistantMessage) => {
      if (done) return;
      done = true;
      settle(message);
      if (iterator?.return)
        void Promise.resolve()
          .then(() => iterator?.return?.())
          .catch(() => undefined);
    };
    async function wait<T>(start: () => T | PromiseLike<T>, ms: number) {
      signal.throwIfAborted();
      let interrupt!: (cause: unknown) => void;
      const interrupted = new Promise<never>((_, reject) => {
        interrupt = reject;
      });
      const cancel = () => interrupt(signal.reason);
      signal.addEventListener('abort', cancel, { once: true });
      const timer =
        ms > 0
          ? setTimeout(() => controller.abort(new Error('Provider timed out')), ms)
          : undefined;
      try {
        return await Promise.race([
          interrupted,
          Promise.resolve().then(() => {
            signal.throwIfAborted();
            return start();
          }),
        ]);
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
      }
    }
    async function* events(): AsyncGenerator<AssistantMessageEvent> {
      try {
        const source = await wait<AssistantMessageEventStream>(
          () => send(model, context, { ...options, signal }),
          limits.firstEventTimeoutMs,
        );
        iterator = source[Symbol.asyncIterator]();
        let first = true;
        while (!done) {
          const next = await wait(
            () => iterator!.next(),
            first ? limits.firstEventTimeoutMs : limits.idleTimeoutMs,
          );
          first = false;
          if (next.done) {
            close(await wait(() => source.result(), limits.idleTimeoutMs));
            return;
          }
          const event = next.value;
          if (event.type === 'error') close(event.error);
          else if (event.type === 'done') close(event.message);
          else last = event.partial;
          yield event;
        }
      } catch (cause) {
        const cancelled = !!options?.signal?.aborted;
        const error = failedReply(
          model,
          cancelled
            ? 'Request cancelled'
            : cause instanceof Error
              ? cause.message
              : 'Provider failed',
          cancelled,
          last,
        );
        close(error);
        yield { type: 'error', reason: cancelled ? 'aborted' : 'error', error };
      } finally {
        if (!done) {
          controller.abort();
          close(failedReply(model, 'Request cancelled', true, last));
        }
      }
    }
    const stream = events();
    const ready = stream.next();
    let claimed = false;
    async function* replay() {
      if (claimed) return;
      claimed = true;
      try {
        const head = await ready;
        if (!head.done) yield head.value;
        yield* stream;
      } finally {
        await stream.return(undefined);
      }
    }
    return {
      [Symbol.asyncIterator]: replay,
      result: async () => {
        if (!claimed)
          for await (const event of replay()) {
            if (event.type === 'done' || event.type === 'error') break;
          }
        return final;
      },
    };
  };
}
