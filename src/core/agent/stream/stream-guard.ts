import { WireHistory } from '../turn/provider/wire-observation';
import { OutputBoundary, OutputError } from '../turn/execution/output';
import { RequestPayload, type FileTransport } from '../turn/provider/payload';
import {
  RequestMediaRegistry,
  MediaRecovery,
  type MediaRemoval,
} from '../turn/provider/rejected-media-retry';
import { SignedHistory } from './signed-history';
import { RequestPrefixHistory } from './request-prefix-history';
import { RequestImageCache } from './request-image-cache';
import { ToolArgumentStream } from './tool-argument-stream';
import { interruptedDraft, steeringBoundaryId, type SteeringContext } from './stream-steering';
import { observeStream } from './stream-diagnostics';
import { streamFailure, type StreamTimeout } from './stream-failure';
import type { Agent } from '@earendil-works/pi-agent-core';
import type {
  Api,
  AssistantMessage,
  Model,
  ProviderResponse,
  TranscriptContext,
} from '@earendil-works/pi-ai';
import type { resizeImage } from '@earendil-works/pi-coding-agent';
import { ReplyLoopGuard, replyLoopMessage } from './reply-loop-guard';
import { StreamWatchdog } from './stream-watchdog';
import { mediaRetry, requestMedia } from './request-media';
import type { RequestTrace } from '../context/request-trace';
import type { TraceScope } from '../../data/diagnostics/trace';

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

export type RequestMeter = (
  context: TranscriptContext,
  model?: Model<Api>,
) => ((reply: AssistantMessage) => void) | undefined;

export function guardStream(
  stream: Agent['streamFunction'],
  resize: typeof resizeImage,
  listenForSteering?: (interrupt: (context?: SteeringContext) => void) => () => void,
  isCompacting?: () => boolean,
  scope?: TraceScope,
  meter?: RequestMeter,
  trace?: RequestTrace,
  files?: FileTransport,
): Agent['streamFunction'] {
  const payloads = new RequestPayload(files);
  const signatures = new SignedHistory();
  const images = new RequestImageCache();
  const registry = new RequestMediaRegistry();
  const wireHistory = new WireHistory();
  const history = new RequestPrefixHistory(trace);
  return async (model, context, options) => {
    const summary = isCompacting?.() ?? false;
    const checkSummary = (message: AssistantMessage) => {
      if (
        summary &&
        message.stopReason === 'stop' &&
        !message.content.some((block) => block.type === 'text' && block.text.trim())
      )
        throw new Error('The model returned an empty compaction summary.');
    };
    const { createAssistantMessageEventStream } = await import('@earendil-works/pi-ai');
    const { isContextOverflow, isRetryableAssistantError } =
      await import('@earendil-works/pi-ai/compat');
    const output = createAssistantMessageEventStream();
    const controller = new AbortController();
    const signal = options?.signal
      ? AbortSignal.any([options.signal, controller.signal])
      : controller.signal;
    let account: ReturnType<RequestMeter>;
    const settleMeter = (message: AssistantMessage) => {
      const current = account;
      account = undefined;
      current?.(message);
    };
    let recovery: MediaRecovery | undefined;
    let partial: AssistantMessage | undefined;
    let response: ProviderResponse | undefined;
    let metrics: ReturnType<typeof observeStream>;
    const emptyReply = (): AssistantMessage => ({
      role: 'assistant',
      api: model.api,
      provider: model.provider,
      model: model.id,
      timestamp: Date.now(),
      stopReason: 'stop',
      content: [],
      usage: {
        input: 0,
        output: 0,
        totalTokens: 0,
        cacheRead: 0,
        cacheWrite: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    });
    let release: (() => void) | undefined;
    const stopListening = () => {
      release?.();
      release = undefined;
    };
    const finish = (message: AssistantMessage, kind?: StreamTimeout | 'reply_loop') => {
      recovery?.settle(['stop', 'length', 'toolUse'].includes(message.stopReason));
      settleMeter(message);
      if (message.stopReason !== 'error') {
        metrics?.finish(message);
        return message;
      }
      const result = streamFailure(
        message,
        response,
        kind,
        isRetryableAssistantError(message),
        isContextOverflow(message, model.contextWindow),
      );
      metrics?.finish(message, result.failure);
      return result.message;
    };
    const fail = (message: string, kind?: StreamTimeout | 'reply_loop') => {
      if (controller.signal.aborted) return;
      watchdog.dispose();
      options?.signal?.removeEventListener('abort', cancel);
      const reason = options?.signal?.aborted ? 'aborted' : 'error';
      const error: AssistantMessage = {
        ...(partial ? structuredClone(partial) : emptyReply()),
        stopReason: reason,
        errorMessage: message,
      };
      output.push({ type: 'error', reason, error: finish(error, kind) });
      controller.abort();
    };
    const watchdog = new StreamWatchdog(model, options?.timeoutMs, fail);
    const cancel = () => fail('Request cancelled');
    const run = async () => {
      options?.signal?.throwIfAborted();
      options?.signal?.addEventListener('abort', cancel, { once: true });
      if (!summary)
        release = listenForSteering?.((context) => {
          if (signal.aborted) return;
          stopListening();
          watchdog.dispose();
          const message = { ...emptyReply(), responseId: steeringBoundaryId };
          message.diagnostics = [
            {
              type: steeringBoundaryId,
              timestamp: message.timestamp,
              details: { ...context, draft: interruptedDraft(partial) },
            },
          ];
          recovery?.settle(false);
          settleMeter(partial ?? message);
          metrics?.finish(message);
          output.push({ type: 'done', reason: 'stop', message });
          controller.abort();
        });
      let fallback: ReturnType<typeof mediaRetry>;
      let started = false;
      let generation = 0;
      let media: Awaited<ReturnType<typeof requestMedia>> | undefined;
      let removal: MediaRemoval | undefined;
      for (;;) {
        metrics = observeStream(removal ?? fallback, scope, summary);
        if (!metrics) {
          history.reset();
          wireHistory.reset();
        } else if (!summary) metrics.wire = wireHistory.begin(model);
        const prefix = metrics && !summary ? history.attempt(model) : undefined;
        if (metrics) metrics.prefix = prefix;
        watchdog.beginAttempt();
        partial = undefined;
        response = undefined;
        if (!media) {
          media = await waitFor(
            requestMedia(context.messages, model, resize, signal, fallback, images),
            signal,
          );
          signal.throwIfAborted();
          recovery = media.count
            ? new MediaRecovery(model, media.messages, registry, {
                sessionId: scope?.sessionId,
                turnId: scope?.turnId,
              })
            : undefined;
        }
        signal.throwIfAborted();
        const projected = recovery?.project();
        const omitted = projected?.omitted ?? 0;
        const count = media.count - omitted;
        const request = signatures.prepare(
          model,
          projected?.messages ?? media.messages,
          context.messages,
        );
        const outbound = { ...context, messages: request.messages };
        if (metrics) {
          metrics.measureTools(request.messages);
          metrics.images = count;
          metrics.remembered = projected?.remembered ?? 0;
          metrics.media = { ...media.stats, omitted: media.stats.omitted + omitted };
        }
        let dispatched = false;
        let committed = false;
        const retryMedia = (error: AssistantMessage) => {
          if (
            signal.aborted ||
            !dispatched ||
            !count ||
            committed ||
            error.stopReason !== 'error' ||
            error.content.length
          )
            return false;
          const specific = recovery?.retry(error.errorMessage);
          const retry =
            specific ?? (!fallback && !removal ? mediaRetry(error.errorMessage ?? '') : undefined);
          if (!retry) return false;
          settleMeter(error);
          metrics?.finish(error, 'media', retry);
          if (retry === 'content' || retry === 'count') removal = retry;
          else {
            fallback = retry;
            media = undefined;
            recovery = undefined;
          }
          return true;
        };
        try {
          metrics?.metering();
          account = meter?.(outbound, model);
          signal.throwIfAborted();
          dispatched = true;
          metrics?.dispatch();
          const attempt = ++generation;
          const source = await waitFor(
            Promise.resolve(
              stream(model, outbound, {
                ...options,
                timeoutMs: watchdog.requestMs,
                maxRetries: 0,
                onProviderStreamEvent: (event, route) => {
                  if (signal.aborted || attempt !== generation) return;
                  metrics?.wire?.observe(event);
                  return options?.onProviderStreamEvent?.(event, route);
                },
                onResponse: (received, route) => {
                  if (signal.aborted || attempt !== generation) return;
                  response = received;
                  metrics?.response(received.status, received.headers ?? {});
                  return options?.onResponse?.(received, route);
                },
                signal,
                ...((prefix || files || metrics) && {
                  onPayload: async (payload, route) => {
                    const replacement = await options?.onPayload?.(payload, route);
                    signal.throwIfAborted();
                    const patched = files
                      ? await payloads.patch(model, replacement ?? payload, signal)
                      : undefined;
                    const actual = patched ?? replacement ?? payload;
                    if (attempt !== generation || signal.aborted) return;
                    metrics?.capture(actual);
                    metrics?.wire?.capture(actual);
                    prefix?.capture(actual);
                    return patched ?? replacement;
                  },
                }),
              }),
            ),
            signal,
          );
          const tails = { text_delta: '', thinking_delta: '' };
          const loopGuard = new ReplyLoopGuard();
          const toolArguments = new ToolArgumentStream();
          const boundary = new OutputBoundary();
          const iterator = source[Symbol.asyncIterator]();
          let finished = false;
          let ended = false;
          try {
            for (;;) {
              const next = await waitFor(iterator.next(), signal);
              if (next.done) {
                ended = true;
                break;
              }
              const event = next.value;
              if (signal.aborted) return;
              metrics?.observe(event);
              if ('partial' in event) partial = event.partial;
              if (event.type === 'error' && event.reason === 'error' && retryMedia(event.error))
                break;
              if (event.type === 'start') {
                if (event.partial.content.length) committed = true;
                watchdog.received();
                if (started) continue;
                started = true;
              }
              if (event.type !== 'start') committed = true;
              if (event.type !== 'start') watchdog.received();
              if (event.type === 'text_delta' || event.type === 'thinking_delta') {
                tails[event.type] = (tails[event.type] + event.delta).slice(-4096);
                if (repeatingReply(tails[event.type]))
                  return fail('Model stopped after repeated output', 'reply_loop');
                const trip = loopGuard.feed(event);
                if (trip) return fail(replyLoopMessage(trip), 'reply_loop');
              }
              toolArguments.observe(event);
              boundary.accept(event);
              if (event.type === 'done') {
                checkSummary(event.message);
                request.remember?.(event.message);
              }
              if (event.type === 'done' || event.type === 'error') {
                stopListening();
                finished = true;
                output.push(
                  event.type === 'error'
                    ? { ...event, error: finish(event.error) }
                    : { ...event, message: finish(event.message) },
                );
                return;
              }
              output.push(event);
            }
            if (ended) {
              const final = await waitFor(source.result(), signal);
              if (retryMedia(final)) continue;
              stopListening();
              checkSummary(final);
              toolArguments.finish(final);
              boundary.finish(final);
              request.remember?.(final);
              output.end(finish(final));
              return;
            }
          } finally {
            generation++;
            if (!finished)
              void Promise.resolve()
                .then(() => iterator.return?.())
                .catch(() => undefined);
          }
        } catch (cause) {
          if (cause instanceof OutputError) {
            partial = undefined;
            throw cause;
          }
          const error: AssistantMessage = {
            ...(partial ?? emptyReply()),
            stopReason: 'error',
            errorMessage: cause instanceof Error ? cause.message : String(cause),
          };
          if (!retryMedia(error)) throw cause;
        }
      }
    };
    void run()
      .catch((error: unknown) => fail(error instanceof Error ? error.message : String(error)))
      .finally(() => {
        watchdog.dispose();
        options?.signal?.removeEventListener('abort', cancel);
        stopListening();
        output.end();
      });
    return output;
  };
}
