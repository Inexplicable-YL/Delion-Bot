import type { Agent } from '@earendil-works/pi-agent-core';
import type { AssistantMessage } from '@earendil-works/pi-ai';
import type { resizeImage } from '@earendil-works/pi-coding-agent';
import { ReplyLoopGuard, replyLoopMessage } from './reply-loop-guard';
import { requestMedia } from './request-media';

function repeatingReply(tail: string) {
  if (tail.length < 512) return false;
  for (let width = 4; width <= Math.min(512, tail.length / 8); width++) {
    if (tail.at(-1) !== tail.at(-1 - width)) continue;
    const unit = tail.slice(-width);
    if (!/[\p{L}\p{N}]/u.test(unit)) continue;
    if (tail.endsWith(unit.repeat(Math.max(8, Math.ceil(512 / width))))) return true;
  }
  return false;
}

function waitFor<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', abort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', abort);
        reject(error);
      },
    );
  });
}

export function guardStream(
  stream: Agent['streamFunction'],
  resize: typeof resizeImage,
): Agent['streamFunction'] {
  return async (model, context, options) => {
    const { createAssistantMessageEventStream } = await import('@earendil-works/pi-ai');
    const output = createAssistantMessageEventStream();
    const controller = new AbortController();
    const signal = options?.signal
      ? AbortSignal.any([options.signal, controller.signal])
      : controller.signal;
    let partial: AssistantMessage | undefined;
    let timer: NodeJS.Timeout;
    const fail = (message: string) => {
      if (controller.signal.aborted) return;
      clearTimeout(timer);
      options?.signal?.removeEventListener('abort', cancel);
      const reason = options?.signal?.aborted ? 'aborted' : 'error';
      const error: AssistantMessage = partial
        ? { ...structuredClone(partial), stopReason: reason, errorMessage: message }
        : {
            role: 'assistant',
            api: model.api,
            provider: model.provider,
            model: model.id,
            timestamp: Date.now(),
            stopReason: reason,
            errorMessage: message,
            content: [],
            usage: {
              input: 0,
              output: 0,
              totalTokens: 0,
              cacheRead: 0,
              cacheWrite: 0,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
          };
      output.push({ type: 'error', reason, error });
      controller.abort();
    };
    const cancel = () => fail('Request cancelled');
    const run = async () => {
      options?.signal?.throwIfAborted();
      options?.signal?.addEventListener('abort', cancel, { once: true });
      for (const fallback of [false, true]) {
        timer = setTimeout(
          () => fail('Request timed out: no model event within 300 seconds'),
          300_000,
        );
        const media = await waitFor(
          requestMedia(context.messages, model, resize, signal, fallback),
          signal,
        );
        signal.throwIfAborted();
        const source = await waitFor(
          Promise.resolve(
            stream(model, { ...context, messages: media.messages }, { ...options, signal }),
          ),
          signal,
        );
        let first = true;
        let committed = false;
        const tails = { text_delta: '', thinking_delta: '' };
        const loopGuard = new ReplyLoopGuard();
        let retry = false;
        const iterator = source[Symbol.asyncIterator]();
        let finished = false;
        try {
          for (;;) {
            const next = await waitFor(iterator.next(), signal);
            if (next.done) break;
            const event = next.value;
            if (signal.aborted) return;
            if ('partial' in event) partial = event.partial;
            if (
              !committed &&
              !fallback &&
              media.count &&
              event.type === 'error' &&
              /\b413\b|payload too large|request entity too large/i.test(
                event.error.errorMessage ?? '',
              )
            ) {
              clearTimeout(timer);
              retry = true;
              break;
            }
            if (event.type !== 'start') committed = true;
            if (first) {
              first = false;
              clearTimeout(timer);
              timer = setTimeout(
                () => fail('Stream timed out: no model event for one hour'),
                3_600_000,
              );
            } else timer.refresh();
            if (event.type === 'text_delta' || event.type === 'thinking_delta') {
              tails[event.type] = (tails[event.type] + event.delta).slice(-4096);
              if (repeatingReply(tails[event.type]))
                return fail('Model stopped after repeated output');
              const trip = loopGuard.feed(event);
              if (trip) return fail(replyLoopMessage(trip));
            }
            output.push(event);
            if (event.type === 'done' || event.type === 'error') {
              finished = true;
              return;
            }
          }
          if (!retry) {
            output.end(await waitFor(source.result(), signal));
            return;
          }
        } finally {
          if (!finished)
            void Promise.resolve()
              .then(() => iterator.return?.())
              .catch(() => undefined);
        }
      }
    };
    void run()
      .catch((error: unknown) => fail(error instanceof Error ? error.message : String(error)))
      .finally(() => {
        clearTimeout(timer);
        options?.signal?.removeEventListener('abort', cancel);
        output.end();
      });
    return output;
  };
}
