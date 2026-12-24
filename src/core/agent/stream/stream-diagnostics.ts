import type { RequestPrefixHistory } from './request-prefix-history';
import { channel } from 'node:diagnostics_channel';
import type { AssistantMessage, AssistantMessageEvent } from '@earendil-works/pi-ai';
import { isSteeringBoundary } from './stream-steering';
import type { requestMedia } from './request-media';
import type { Failure } from './stream-failure';
import { summarizeResponse } from '../context/request-response';
import { randomUUID } from 'node:crypto';
import { hostPorts } from '../../ports';
import { auditWriter } from '../../data/diagnostics/audit-writer';
import type { TraceScope } from '../../data/diagnostics/trace';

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
  private readonly id = randomUUID();
  private readonly parentId: string | undefined;
  images = 0;
  prefix?: ReturnType<RequestPrefixHistory['attempt']>;
  media?: Awaited<ReturnType<typeof requestMedia>>['stats'];

  constructor(
    private readonly fallback: 'reduce' | 'omit' | undefined,
    private readonly scope: TraceScope | undefined,
    private readonly summary: boolean,
  ) {
    this.parentId = (summary ? scope?.compactionId : undefined) ?? scope?.attemptId;
    if (scope && !summary) scope.attemptId = this.id;
  }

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
      provider: message.provider,
      api: message.api,
      model: message.model,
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
    const { sessionId, turnId } = this.scope ?? {};
    if (this.scope && sessionId)
      auditWriter.write({
        area: 'model_attempts',
        database: () => hostPorts().database(),
        correlation: this.scope.correlation(),
        sql: `INSERT INTO model_attempts
          (session_id, metrics, turn_id, attempt_id, parent_id, created_at)
          VALUES (?, ?, ?, ?, ?, ?)`,
        params: [
          sessionId,
          JSON.stringify(metrics),
          turnId ?? null,
          this.id,
          this.parentId ?? null,
          this.startedAt,
        ],
      });
    attempts.publish({
      ...metrics,
      attemptId: this.id,
      ...(this.parentId && { parentId: this.parentId }),
      ...(sessionId && { sessionId }),
      ...(turnId && { turnId }),
    });
  }
}

export function observeStream(
  fallback: 'reduce' | 'omit' | undefined,
  scope: TraceScope | undefined,
  summary: boolean,
) {
  return scope?.sessionId || attempts.hasSubscribers
    ? new StreamDiagnostics(fallback, scope, summary)
    : undefined;
}
