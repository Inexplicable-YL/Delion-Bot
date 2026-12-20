import type { StreamTimeout } from './stream-diagnostics';

const checkMs = 5_000;
const resumeGraceMs = 30_000;

function modelTimeouts(id: string) {
  const value = process.env.DELION_LLM_MODEL_TIMEOUTS;
  if (!value) return;
  try {
    const settings = JSON.parse(value)?.[id] as Record<string, unknown> | undefined;
    return settings;
  } catch {
    return;
  }
}

function timeout(local: unknown, global: string | undefined, fallback: number) {
  for (const value of [local, Number(global)])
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
    model: string,
    callerMs: number | undefined,
    private readonly fail: (message: string, kind: StreamTimeout) => void,
  ) {
    const local = modelTimeouts(model);
    this.firstEventMs = timeout(
      local?.firstEventMs,
      process.env.DELION_LLM_FIRST_EVENT_TIMEOUT_MS,
      300_000,
    );
    this.idleMs = timeout(local?.idleMs, process.env.DELION_LLM_STREAM_IDLE_TIMEOUT_MS, 3600_000);
    this.requestMs = Math.min(
      callerMs && callerMs > 0 ? callerMs : Infinity,
      timeout(local?.requestMs, process.env.DELION_LLM_REQUEST_TIMEOUT_MS, 75 * 60_000),
    );
    this.deadline = this.lastCheck + this.requestMs;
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
