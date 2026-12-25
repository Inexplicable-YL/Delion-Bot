import type { Api, Model } from '@earendil-works/pi-ai';
import {
  LLM_DEFAULT_FIRST_EVENT_TIMEOUT_MS,
  LLM_DEFAULT_REQUEST_TIMEOUT_MS,
  LLM_DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  type LlmModelTimeouts,
} from '../../protocol/llm-models';
import type { StreamTimeout } from './stream-failure';

const checkMs = 5_000;
const resumeGraceMs = 30_000;

function modelTimeouts(id: string) {
  const value = process.env.NISYRO_LLM_MODEL_TIMEOUTS;
  if (!value) return;
  try {
    const settings = JSON.parse(value)?.[id] as Record<string, unknown> | undefined;
    return settings;
  } catch {
    return;
  }
}

function timeout(values: readonly unknown[], fallback: number) {
  for (const value of values)
    if (typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 2147483647)
      return value;
  return fallback;
}

export class StreamWatchdog {
  readonly requestMs: number;
  private readonly deadline: number;
  private readonly firstEventMs: number;
  private readonly idleMs: number;
  private lastCheck = Date.now();
  private lastProgress = this.lastCheck;
  private resumeDeadline = Infinity;
  private started = false;
  private timer?: NodeJS.Timeout;

  constructor(
    model: Model<Api>,
    callerMs: number | undefined,
    private readonly fail: (message: string, kind: StreamTimeout) => void,
  ) {
    const local = modelTimeouts(model.id);
    const settings = model as Model<Api> & LlmModelTimeouts;
    this.firstEventMs = timeout(
      [
        settings.firstEventTimeoutMs,
        local?.firstEventMs,
        Number(process.env.NISYRO_LLM_FIRST_EVENT_TIMEOUT_MS),
      ],
      LLM_DEFAULT_FIRST_EVENT_TIMEOUT_MS,
    );
    this.idleMs = timeout(
      [
        settings.streamIdleTimeoutMs,
        local?.idleMs,
        Number(process.env.NISYRO_LLM_STREAM_IDLE_TIMEOUT_MS),
      ],
      LLM_DEFAULT_STREAM_IDLE_TIMEOUT_MS,
    );
    this.requestMs = Math.min(
      callerMs && callerMs > 0 ? callerMs : Infinity,
      timeout(
        [
          settings.requestTimeoutMs,
          local?.requestMs,
          Number(process.env.NISYRO_LLM_REQUEST_TIMEOUT_MS),
        ],
        LLM_DEFAULT_REQUEST_TIMEOUT_MS,
      ),
    );
    this.deadline = this.lastCheck + this.requestMs;
  }

  remainingMs() {
    return Math.max(1, Math.min(this.requestMs, this.deadline - Date.now()));
  }
  beginAttempt() {
    this.started = false;
    this.lastProgress = Date.now();
    this.resumeDeadline = Infinity;
    clearTimeout(this.timer);
    this.timer = setTimeout(
      this.check,
      Math.min(checkMs, this.firstEventMs, this.deadline - this.lastProgress),
    );
  }

  received() {
    this.started = true;
    this.lastProgress = Date.now();
    this.resumeDeadline = Infinity;
    if (this.idleMs < checkMs) {
      clearTimeout(this.timer);
      this.timer = setTimeout(this.check, Math.min(this.idleMs, this.deadline - this.lastProgress));
    }
  }

  dispose() {
    clearTimeout(this.timer);
  }

  private readonly check = () => {
    const now = Date.now();
    if (now >= this.deadline)
      return this.fail(`Request timed out after ${this.requestMs}ms`, 'request_timeout');
    if (now >= this.resumeDeadline)
      return this.fail(
        'Stream timed out: no model event after a prolonged pause',
        'resume_timeout',
      );
    if (now - this.lastCheck > resumeGraceMs && this.lastProgress <= this.lastCheck)
      this.resumeDeadline = now + resumeGraceMs;
    this.lastCheck = now;
    const silence = this.started ? this.idleMs : this.firstEventMs;
    const eventDeadline =
      this.resumeDeadline === Infinity ? this.lastProgress + silence : this.resumeDeadline;
    if (now >= eventDeadline)
      return this.fail(
        this.started
          ? `Stream timed out: no model event for ${silence}ms`
          : `Request timed out: no model event within ${silence}ms`,
        this.started ? 'idle_timeout' : 'first_event_timeout',
      );
    const next = Math.min(eventDeadline, this.deadline);
    this.timer = setTimeout(this.check, Math.min(next - now, checkMs));
  };
}
