import type { RequestPrefixHistory } from './request-prefix-history';
import { channel } from 'node:diagnostics_channel';
import type { AssistantMessage, AssistantMessageEvent } from '@earendil-works/pi-ai';
import { isSteeringBoundary } from './stream-steering';
import type { requestMedia } from './request-media';
import type { Failure } from './stream-failure';
import { summarizeResponse } from '../context/request-response';
import { hostPorts } from '../../ports';

const attempts = channel('nisyro.agent.model.attempt');

export class StreamDiagnostics {
  private readonly started = performance.now();
  private readonly startedAt = Date.now();
  status?: number;
  private firstEvent: number | undefined;
  private firstOutput: number | undefined;
  private lastEvent: number | undefined;
  private maxGap = 0;
  private events = 0;
  private outputCharacters = 0;
  private finished = false;
  images = 0;
  prefix?: ReturnType<RequestPrefixHistory['attempt']>;
  media?: Awaited<ReturnType<typeof requestMedia>>['stats'];

  constructor(
    private readonly fallback: 'reduce' | 'omit' | undefined,
    private readonly sessionId: string | undefined,
    private readonly summary: boolean,
  ) {}

  observe(event: AssistantMessageEvent) {
    const now = performance.now();
    this.firstEvent ??= now;
    if (this.lastEvent !== undefined) this.maxGap = Math.max(this.maxGap, now - this.lastEvent);
    this.lastEvent = now;
    this.events++;
    if (
      (event.type === 'text_delta' ||
        event.type === 'thinking_delta' ||
        event.type === 'toolcall_delta') &&
      event.delta.length
    ) {
      this.firstOutput ??= now;
      this.outputCharacters += event.delta.length;
    }
  }

  finish(message: AssistantMessage, failure?: Failure, retry?: 'reduce' | 'omit') {
    if (this.finished) return;
    this.finished = true;
    const now = performance.now();
    const elapsed = (time: number | undefined) =>
      time === undefined ? null : Math.round(time - this.started);
    const usage = message.usage;
    const prefix = this.prefix?.finish(
      !isSteeringBoundary(message) &&
        (message.stopReason === 'stop' ||
          message.stopReason === 'toolUse' ||
          message.stopReason === 'length'),
      usage,
      summarizeResponse(message),
    );
    const metrics = {
      startedAt: this.startedAt,
      summary: this.summary,
      httpStatus: this.status ?? null,
      ...(prefix && { prefix }),
      outcome: isSteeringBoundary(message) ? 'steered' : message.stopReason,
      failure: message.stopReason === 'error' ? (failure ?? 'unknown') : null,
      mediaFallback: this.fallback ?? null,
      mediaRetry: retry ?? null,
      imageCount: this.images,
      omittedImageCount: this.media?.omitted ?? 0,
      resizedImageCount: this.media?.resized ?? 0,
      invalidImageCount: this.media?.invalid ?? 0,
      deferredImageCount: this.media?.deferred ?? 0,
      failedImageResizeCount: this.media?.failed ?? 0,
      overBudgetImageCount: this.media?.overBudget ?? 0,
      eventCount: this.events,
      outputCharacters: this.outputCharacters,
      durationMs: elapsed(now),
      firstEventMs: elapsed(this.firstEvent),
      firstOutputMs: elapsed(this.firstOutput),
      longestEventGapMs: Math.round(
        Math.max(this.maxGap, this.lastEvent === undefined ? 0 : now - this.lastEvent),
      ),
      inputTokens: usage.input,
      outputTokens: usage.output,
      cacheReadTokens: usage.cacheRead,
      cacheWriteTokens: usage.cacheWrite,
    };
    if (this.sessionId) {
      try {
        hostPorts()
          .database()
          .prepare('INSERT INTO model_attempts (session_id, metrics) VALUES (?, ?)')
          .run(this.sessionId, JSON.stringify(metrics));
      } catch {
        console.error('Could not record model attempt');
      }
    }
    attempts.publish(metrics);
  }
}

export function observeStream(
  fallback: 'reduce' | 'omit' | undefined,
  sessionId: string | undefined,
  summary: boolean,
) {
  return sessionId || attempts.hasSubscribers
    ? new StreamDiagnostics(fallback, sessionId, summary)
    : undefined;
}
