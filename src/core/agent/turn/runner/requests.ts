import type { AgentSessionEvent } from '@earendil-works/pi-coding-agent';
import type { AssistantMessage, AssistantMessageEvent } from '@earendil-works/pi-ai';
import { Redactor } from '../../../data/diagnostics/redact';
import { Distribution, Intervals } from './activity';
import { isEffectiveOutputEvent } from '../provider/timing';
const bounds = [10, 25, 50, 100, 250, 500, 1000, 2000, 5000, 10000, 30000, 60000, 120000, 300000];
const strictRedactor = new Redactor({ strict: true, limits: { text: 1024 } });
export interface RequestErrorExcerpt {
  stage: 'model' | 'compaction';
  code: string;
  snippet: string;
}
function safeModelLabel(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 128) return undefined;
  return /^[A-Za-z0-9._:/@-]+$/.test(trimmed) ? trimmed : undefined;
}
class TokenTotals {
  private input = 0;
  private output = 0;
  private read = 0;
  private write = 0;
  private invalid = 0;
  private peakContext = 0;
  private safe(value: number) {
    if (Number.isSafeInteger(value) && value >= 0) return value;
    this.invalid++;
    return 0;
  }
  add(message: AssistantMessage) {
    const usage = message.usage;
    if (!usage) {
      this.invalid++;
      return;
    }
    const input = this.safe(usage.input);
    const output = this.safe(usage.output);
    const read = this.safe(usage.cacheRead);
    const write = this.safe(usage.cacheWrite);
    this.input += input;
    this.output += output;
    this.read += read;
    this.write += write;
    const context = input + read + write;
    if (context > this.peakContext) this.peakContext = context;
  }
  snapshot() {
    const prompt = this.input + this.read + this.write;
    return {
      input: this.input,
      output: this.output,
      cacheRead: this.read,
      cacheWrite: this.write,
      prompt,
      invalid: this.invalid,
      peakContext: this.peakContext,
      cacheReadRatio: prompt > 0 ? this.read / prompt : undefined,
    };
  }
}
interface Request {
  since: number;
  firstEvent?: number;
  firstOutput?: number;
  firstText?: number;
  latest?: number;
}
export class RequestActivity {
  private readonly usage = new TokenTotals();
  private readonly response = new Distribution(bounds);
  private readonly firstEvent = new Distribution(bounds);
  private readonly firstOutput = new Distribution(bounds);
  private readonly firstText = new Distribution(bounds);
  private readonly gaps = new Distribution(bounds);
  private readonly retry = new Intervals();
  private readonly compaction = new Intervals();
  private readonly summaryRetry = new Intervals();
  private interrupted = 0;
  private completed = 0;
  private failed = 0;
  private cancelled = 0;
  private toolUse = 0;
  private truncated = 0;
  private pending = 0;
  private deferred = 0;
  private observed = 0;
  private textCharacters = 0;
  private argumentCharacters = 0;
  private thinkingCharacters = 0;
  private current?: Request;
  private compactionErrors = 0;
  private compactionAborts = 0;
  private successfulCompactions = 0;
  private compactionRetries = 0;
  private retryDelayMs = 0;
  private recovered = 0;
  private exhausted = 0;
  private modelMeta?: { provider?: string; api?: string; id?: string };
  private readonly modelErrors: RequestErrorExcerpt[] = [];
  private readonly compactionErrorsList: RequestErrorExcerpt[] = [];
  start(now: number) {
    if (this.current) this.interrupted++;
    this.current = { since: now };
  }
  update(event: AssistantMessageEvent, now: number) {
    this.observed++;
    const request = this.current;
    if (!request) return;
    if (request.latest !== undefined) this.gaps.record(now - request.latest);
    request.latest = now;
    request.firstEvent ??= now;
    if (!isEffectiveOutputEvent(event)) return;
    request.firstOutput ??= now;
    switch (event.type) {
      case 'text_delta':
        request.firstText ??= now;
        this.textCharacters += event.delta.length;
        break;
      case 'thinking_delta':
        this.thinkingCharacters += event.delta.length;
        break;
      case 'toolcall_delta':
        this.argumentCharacters += event.delta.length;
        break;
    }
  }
  finish(message: AssistantMessage, now: number) {
    const request = this.current;
    this.current = undefined;
    if (request) {
      this.response.record(now - request.since);
      if (request.firstEvent !== undefined)
        this.firstEvent.record(request.firstEvent - request.since);
      if (request.firstOutput !== undefined)
        this.firstOutput.record(request.firstOutput - request.since);
      if (request.firstText !== undefined) this.firstText.record(request.firstText - request.since);
    }
    this.usage.add(message);
    const provider = safeModelLabel(message.provider);
    const api = safeModelLabel(message.api);
    const id = safeModelLabel(message.model);
    if (provider || api || id) {
      this.modelMeta = {
        ...(provider && { provider }),
        ...(api && { api }),
        ...(id && { id }),
      };
    }
    switch (message.stopReason) {
      case 'error':
        this.failed++;
        if (this.modelErrors.length < 2 && typeof message.errorMessage === 'string') {
          const snippet = strictRedactor.text(message.errorMessage.trim().slice(0, 4096), 1024);
          if (snippet) this.modelErrors.push({ stage: 'model', code: 'MODEL_ERROR', snippet });
        }
        break;
      case 'aborted':
        this.cancelled++;
        break;
      case 'toolUse':
        this.toolUse++;
        break;
      case 'length':
        this.truncated++;
        break;
      case 'stop':
        this.completed++;
        break;
      case 'deferred':
        this.deferred++;
        break;
      default:
        this.pending++;
    }
  }
  observe(event: AgentSessionEvent, now: number) {
    switch (event.type) {
      case 'message_start':
        if (event.message.role === 'assistant') this.start(now);
        break;
      case 'message_update':
        if (event.message.role === 'assistant') this.update(event.assistantMessageEvent, now);
        break;
      case 'message_end':
        if (event.message.role === 'assistant') this.finish(event.message, now);
        break;
      case 'compaction_start':
        this.compaction.start(now);
        break;
      case 'compaction_end':
        this.compaction.stop(now);
        if (event.aborted) this.compactionAborts++;
        else if (event.errorMessage) {
          this.compactionErrors++;
          if (this.compactionErrorsList.length < 1) {
            const snippet = strictRedactor.text(event.errorMessage.trim().slice(0, 4096), 1024);
            if (snippet) {
              this.compactionErrorsList.push({
                stage: 'compaction',
                code: 'COMPACTION_ERROR',
                snippet,
              });
            }
          }
        } else if (event.result) this.successfulCompactions++;
        if (event.willRetry) this.compactionRetries++;
        break;
      case 'auto_retry_start':
        this.retry.start(now);
        if (Number.isFinite(event.delayMs) && event.delayMs > 0) this.retryDelayMs += event.delayMs;
        break;
      case 'auto_retry_end':
        this.retry.stop(now);
        if (event.success) this.recovered++;
        else this.exhausted++;
        break;
      case 'summarization_retry_scheduled':
        this.summaryRetry.start(now);
        break;
      case 'summarization_retry_attempt_start':
      case 'summarization_retry_finished':
        this.summaryRetry.stop(now);
        break;
    }
  }
  snapshot(now: number) {
    return {
      events: this.observed,
      interrupted: this.interrupted + Number(this.current !== undefined),
      model: this.modelMeta,
      errorExcerpts: [...this.modelErrors, ...this.compactionErrorsList],
      usage: this.usage.snapshot(),
      responses: {
        completed: this.completed,
        failed: this.failed,
        cancelled: this.cancelled,
        toolUse: this.toolUse,
        truncated: this.truncated,
        pending: this.pending,
        deferred: this.deferred,
      },
      latency: {
        firstEvent: this.firstEvent.snapshot(),
        firstOutput: this.firstOutput.snapshot(),
        firstText: this.firstText.snapshot(),
        response: this.response.snapshot(),
        eventGaps: this.gaps.snapshot(),
      },
      characters: {
        text: this.textCharacters,
        thinking: this.thinkingCharacters,
        arguments: this.argumentCharacters,
      },
      retry: {
        ...this.retry.snapshot(now),
        delayMs: this.retryDelayMs,
        recovered: this.recovered,
        exhausted: this.exhausted,
      },
      compaction: {
        ...this.compaction.snapshot(now),
        completed: this.successfulCompactions,
        aborted: this.compactionAborts,
        failed: this.compactionErrors,
        retries: this.compactionRetries,
        summaryRetry: this.summaryRetry.snapshot(now),
      },
    };
  }
}
