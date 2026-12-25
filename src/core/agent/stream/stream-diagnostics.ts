import type { DispatchEvidence } from '../turn/provider/dispatch/transaction';
import type { OutputWriter } from '../turn/execution/output-writer';
import { routeAttempt, type MediaStrategy } from '../turn/runner/attempts';
import type { WireHistory } from '../turn/provider/wire-observation';
import {
  parseGatewayServerTiming,
  responseHeader,
  managedTransportMs,
} from '../turn/provider/timing';
import { measureToolContext } from '../turn/execution/tool-context-size';
import type { Message } from '@earendil-works/pi-ai';
import { summarizeProviderPayload } from '../turn/provider/payload-summary';
import { summarizeProviderError } from '../turn/provider/provider-error-summary';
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
  writer?: OutputWriter;
  dispatchEvidence?: () => DispatchEvidence;
  private readonly physical: ReturnType<typeof routeAttempt>;
  private readonly turnAtStart?: string;
  metering() {
    this.physical?.metering();
  }
  dispatch() {
    this.physical?.dispatch();
  }
  private readonly started = performance.now();
  private readonly startedAt = Date.now();
  wire?: ReturnType<WireHistory['begin']>;
  status?: number;
  private timing?: { headerWaitMs: number; transportMs?: number; gwMs?: number; upMs?: number };
  response(status: number, headers: Record<string, string>) {
    this.status = status;
    const headerWaitMs = Math.round(performance.now() - this.started);
    const durations = parseGatewayServerTiming(responseHeader(headers, 'server-timing'));
    this.timing = {
      headerWaitMs,
      ...durations,
      transportMs: managedTransportMs(headerWaitMs, durations),
    };
  }
  private payload?: { bytes?: number; messages?: number; tools: number; emptyBlocks: number };
  capture(payload: unknown) {
    try {
      this.payload = summarizeProviderPayload(payload);
    } catch {
      this.payload = undefined;
    }
  }
  private tools?: {
    argumentBytes: number;
    resultBytes: number;
    itemCount: number;
    largestBytes: number;
    toolCount: number;
  };
  measureTools(messages: Message[]) {
    const { argumentBytes, resultBytes, itemCount, largest, byTool } = measureToolContext(messages);
    if (itemCount)
      this.tools = {
        argumentBytes,
        resultBytes,
        itemCount,
        largestBytes: largest?.bytes ?? 0,
        toolCount: byTool.size,
      };
  }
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
  remembered = 0;
  prefix?: ReturnType<RequestPrefixHistory['attempt']>;
  media?: Awaited<ReturnType<typeof requestMedia>>['stats'];

  constructor(
    private readonly fallback: MediaStrategy | undefined,
    private readonly scope: TraceScope | undefined,
    private readonly summary: boolean,
    private readonly chain?: { id: string },
  ) {
    this.turnAtStart = scope?.turnId;
    this.physical = routeAttempt(scope, summary, chain);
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

  finish(message: AssistantMessage, failure?: Failure, retry?: MediaStrategy) {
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
    const wire = this.wire?.finish(message);
    const dispatch = this.dispatchEvidence?.();
    const metrics = {
      ...(dispatch && { dispatch }),
      ...(this.writer && { delivery: this.writer.stats }),
      ...(wire && { wire }),
      requestId: this.chain?.id,
      startedAt: this.startedAt,
      provider: message.provider,
      api: message.api,
      model: message.model,
      summary: this.summary,
      ...(this.tools && { toolContext: this.tools }),
      ...(this.timing && { timing: this.timing }),
      httpStatus: this.status ?? null,
      ...(this.payload && { request: this.payload }),
      ...(message.stopReason === 'error' &&
        message.errorMessage && { providerError: summarizeProviderError(message.errorMessage) }),
      ...(prefix && { prefix }),
      outcome: isSteeringBoundary(message) ? 'steered' : message.stopReason,
      failure: message.stopReason === 'error' ? (failure ?? 'unknown') : null,
      mediaFallback: this.fallback ?? null,
      mediaRetry: retry ?? null,
      imageCount: this.images,
      rememberedOmissionCount: this.remembered,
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
    this.physical?.finish({
      reason: isSteeringBoundary(message) ? 'steered' : message.stopReason,
      usage,
      status: this.status,
      failure,
      retry,
      mediaFallback: this.fallback,
      images: this.images,
      omitted: this.media?.omitted ?? 0,
      remembered: this.remembered,
      requestBytes: this.payload?.bytes,
      firstOutputMs: metrics.firstOutputMs ?? undefined,
      headerWaitMs: this.timing?.headerWaitMs,
      gapMs: metrics.longestEventGapMs,
      dispatch,
      delivery: this.writer?.stats,
    });
    const sessionId = this.scope?.sessionId;
    const turnId = this.turnAtStart;
    if (this.scope && sessionId)
      auditWriter.write({
        area: 'model_attempts',
        database: () => hostPorts().database(),
        correlation: { sessionId, turnId },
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
  fallback: MediaStrategy | undefined,
  scope: TraceScope | undefined,
  summary: boolean,
  chain?: { id: string },
) {
  return scope?.sessionId || attempts.hasSubscribers
    ? new StreamDiagnostics(fallback, scope, summary, chain)
    : undefined;
}
