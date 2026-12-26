import { StreamTermination } from '../turn/execution/delivery/termination';
import { MediaReplay } from '../turn/provider/media/replay';
import { randomUUID } from 'node:crypto';
import { ProviderDispatch } from '../turn/provider/dispatch/transaction';
import { transportFailure } from '../turn/provider/transport-failure';
import { ProviderSource, waitFor } from '../turn/provider/source';
import { WireHistory } from '../turn/provider/wire-observation';
import { OutputWriter } from '../turn/execution/output-writer';
import { OutputError } from '../turn/execution/output';
import { RequestPayload, type FileTransport } from '../turn/provider/payload';
import { RequestMediaRegistry, MediaRecovery } from '../turn/provider/rejected-media-retry';
import { SignedHistory } from './signed-history';
import { RequestPrefixHistory } from './request-prefix-history';
import { RequestImageCache } from './request-image-cache';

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
    const finish = (message: AssistantMessage, kind?: StreamTimeout | 'reply_loop') => {
      recovery?.settle(['stop', 'length', 'toolUse'].includes(message.stopReason));
      termination.meter(message);
      if (message.stopReason !== 'error') {
        termination.observe(() => metrics?.finish(message));
        return message;
      }
      const result = streamFailure(
        message,
        response,
        kind,
        isRetryableAssistantError(message),
        isContextOverflow(message, model.contextWindow),
      );
      termination.observe(() => metrics?.finish(message, result.failure));
      return result.message;
    };
    const fail = (message: string, kind?: StreamTimeout | 'reply_loop') => {
      const reason = options?.signal?.aborted ? 'aborted' : 'error';
      termination.end(
        reason === 'aborted' ? 'cancelled' : kind && kind !== 'reply_loop' ? 'timeout' : 'failure',
        () => {
          const error: AssistantMessage = {
            ...(partial ? structuredClone(partial) : emptyReply()),
            stopReason: reason,
            errorMessage: message,
          };
          output.push({ type: 'error', reason, error: finish(error, kind) });
        },
      );
    };
    const watchdog = new StreamWatchdog(model, options?.timeoutMs, fail);
    const cancel = () => fail('Request cancelled');
    const termination = new StreamTermination({
      controller,
      signal: options?.signal,
      cancel,
      dispose: () => watchdog.dispose(),
    });
    const run = async () => {
      termination.listen();
      if (termination.closed) return;
      if (!summary)
        termination.attach(
          listenForSteering?.((context) => {
            if (signal.aborted) return;
            termination.end('steered', () => {
              const message = { ...emptyReply(), responseId: steeringBoundaryId };
              message.diagnostics = [
                {
                  type: steeringBoundaryId,
                  timestamp: message.timestamp,
                  details: { ...context, draft: interruptedDraft(partial) },
                },
              ];
              recovery?.settle(false);
              termination.meter(partial ?? message);
              metrics?.finish(message);
              output.push({ type: 'done', reason: 'stop', message });
            });
          }),
        );
      if (termination.closed) return;
      let fallback: ReturnType<typeof mediaRetry>;
      let started = false;
      const chain = { id: randomUUID() };

      let media: Awaited<ReturnType<typeof requestMedia>> | undefined;
      const replay = new MediaReplay(model);
      for (;;) {
        metrics = observeStream(replay.strategy, scope, summary, chain);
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

        const source = new ProviderSource(signal);
        const attempt = metrics;
        const dispatch = new ProviderDispatch({
          model,
          signal: source.signal,
          callbacks: options,
          files: files && !replay.forceInline ? payloads : undefined,
          response: (received) => {
            response = received;
            attempt?.response(received.status, received.headers);
          },
          observe: (event) => attempt?.wire?.observe(event),
          capture: (actual) => {
            attempt?.capture(actual);
            attempt?.wire?.capture(actual);
            prefix?.capture(actual);
          },
        });
        if (attempt) attempt.dispatchEvidence = () => dispatch.snapshot();
        const retryMedia = (error: AssistantMessage) => {
          const retry = replay.decide({
            signal,
            dispatched,
            blocked: dispatch.retryBlocked,
            commitment: dispatch.commitment,
            count,
            message: error,
            response,
            recovery,
            receipt: dispatch.receipt,
            fallback: mediaRetry,
          });
          if (!retry) return false;
          termination.meter(error);
          termination.observe(() => metrics?.finish(error, 'media', retry));
          if (retry === 'reduce' || retry === 'omit') {
            fallback = retry;
            media = undefined;
            recovery = undefined;
          }
          return true;
        };
        try {
          metrics?.metering();
          termination.startMeter(meter?.(outbound, model), () => ({
            ...emptyReply(),
            stopReason: 'aborted',
          }));
          signal.throwIfAborted();
          dispatched = true;
          metrics?.dispatch();
          await source.open(() =>
            stream(model, outbound, {
              ...options,
              timeoutMs: watchdog.remainingMs(),
              maxRetries: 0,
              signal: source.signal,
              onProviderStreamEvent: dispatch.onProviderStreamEvent,
              onResponse: dispatch.onResponse,
              ...((model.api === 'anthropic-messages' ||
                prefix ||
                files ||
                metrics ||
                options?.onPayload) && { onPayload: dispatch.onPayload }),
            }),
          );
          const tails = { text_delta: '', thinking_delta: '' };
          const loopGuard = new ReplyLoopGuard();
          const writer = new OutputWriter();
          if (metrics) metrics.writer = writer;
          let ended = false;
          for (;;) {
            const next = await source.next();
            if (next.done) {
              ended = true;
              break;
            }
            if (signal.aborted) return;
            const event = writer.accept(next.value);
            dispatch.commitment.accept(event);
            metrics?.observe(event);
            if ('partial' in event) {
              partial = event.partial;
            }

            if (event.type === 'error' && event.reason === 'error' && retryMedia(event.error))
              break;
            if (event.type === 'start') {
              watchdog.received();
              if (started) continue;
              started = true;
            }
            if (event.type !== 'start') {
              dispatch.delivered();
            }
            if (event.type !== 'start') watchdog.received();
            if (event.type === 'text_delta' || event.type === 'thinking_delta') {
              tails[event.type] = (tails[event.type] + event.delta).slice(-4096);
              if (repeatingReply(tails[event.type]))
                return fail('Model stopped after repeated output', 'reply_loop');
              const trip = loopGuard.feed(event);
              if (trip) return fail(replyLoopMessage(trip), 'reply_loop');
            }

            if (event.type === 'done') {
              checkSummary(event.message);
              dispatch.receipt?.accept();
              request.remember?.(event.message);
            }
            if (event.type === 'done' || event.type === 'error') {
              termination.end('event', () =>
                output.push(
                  event.type === 'error'
                    ? { ...event, error: finish(event.error) }
                    : { ...event, message: finish(event.message) },
                ),
              );
              return;
            }
            output.push(event);
          }
          if (ended) {
            const final = writer.finish(await source.result());
            if (retryMedia(final)) continue;
            checkSummary(final);
            if (final.stopReason !== 'error' && final.stopReason !== 'aborted') {
              dispatch.receipt?.accept();
              request.remember?.(final);
            }
            termination.end('result', () => output.end(finish(final)));
            return;
          }
        } catch (cause) {
          if (cause instanceof OutputError) {
            partial = undefined;
            throw cause;
          }
          const failure = transportFailure(cause, response);
          response = failure.response;
          if (response?.status) metrics?.response(response.status, response.headers ?? {});
          const error: AssistantMessage = {
            ...(partial ?? emptyReply()),
            stopReason: 'error',
            errorMessage: failure.message,
          };
          if (!retryMedia(error)) throw new Error(failure.message, { cause });
        } finally {
          dispatch.close();
          source.close();
        }
      }
    };
    void run()
      .catch((error: unknown) => fail(error instanceof Error ? error.message : String(error)))
      .finally(() => {
        termination.finish();
        output.end();
      });
    return output;
  };
}
