import type { RequestPrefixHistory } from './request-prefix-history';
import { channel } from 'node:diagnostics_channel';
import type { AssistantMessage, AssistantMessageEvent } from '@earendil-works/pi-ai';
import { isSteeringBoundary } from './stream-steering';
import { mediaRetry, type requestMedia } from './request-media';

const attempts = channel('delion.agent.model.attempt');

export type StreamTimeout =
  'first_event_timeout' | 'idle_timeout' | 'request_timeout' | 'resume_timeout';

type Failure =
  | StreamTimeout
  | 'reply_loop'
  | 'media'
  | 'authentication'
  | 'permission'
  | 'quota'
  | 'rate_limit'
  | 'context_limit'
  | 'network'
  | 'provider_timeout'
  | 'provider_unavailable'
  | 'unknown';

function failureKind(message: string): Failure {
  if (/\b401\b|invalid (?:api[ _-]?key|token)|authentication failed|unauthorized/i.test(message))
    return 'authentication';
  if (/\b403\b|permission denied|forbidden/i.test(message)) return 'permission';
  if (/insufficient[_ ]quota|billing|credit balance|out of credits/i.test(message)) return 'quota';
  if (/\b429\b|rate[_ -]?limit|too many requests/i.test(message)) return 'rate_limit';
  if (
    /context[_ ](?:length|window)|too many (?:input )?tokens|prompt is too long|input is too long/i.test(
      message,
    )
  )
    return 'context_limit';
  if (mediaRetry(message)) return 'media';
  if (/\b(?:408|504)\b|ETIMEDOUT|timed? ?out/i.test(message)) return 'provider_timeout';
  if (
    /ECONN(?:RESET|REFUSED)|ENOTFOUND|EAI_AGAIN|fetch failed|socket hang up|network error|connection (?:closed|lost|reset)/i.test(
      message,
    )
  )
    return 'network';
  if (/\b5\d\d\b|overloaded|service unavailable/i.test(message)) return 'provider_unavailable';
  return 'unknown';
}

export class StreamDiagnostics {
  private readonly started = performance.now();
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

  constructor(private readonly fallback: 'reduce' | 'omit' | undefined) {}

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
    );
    attempts.publish({
      ...(prefix && { prefix }),
      outcome: isSteeringBoundary(message) ? 'steered' : message.stopReason,
      failure:
        message.stopReason === 'error'
          ? (failure ?? failureKind(message.errorMessage ?? ''))
          : null,
      mediaFallback: this.fallback ?? null,
      mediaRetry: retry ?? null,
      imageCount: this.images,
      omittedImageCount: this.media?.omitted ?? 0,
      resizedImageCount: this.media?.resized ?? 0,
      invalidImageCount: this.media?.invalid ?? 0,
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
    });
  }
}

export function observeStream(fallback: 'reduce' | 'omit' | undefined) {
  return attempts.hasSubscribers ? new StreamDiagnostics(fallback) : undefined;
}
