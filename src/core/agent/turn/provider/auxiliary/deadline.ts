import { setTimeout as sleep } from 'node:timers/promises';
import { waitFor } from '../source';
interface RetryPolicy {
  maxRetries: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  maxRetryElapsedMs?: number;
}
function millis(value: number | undefined, fallback: number) {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return fallback;
  return Math.max(1, Math.min(2147483647, Math.floor(value)));
}
export class AuxiliaryDeadline {
  private readonly owner = new AbortController();
  private readonly timer: NodeJS.Timeout;
  private readonly began = performance.now();
  readonly signal: AbortSignal;
  readonly totalMs: number;
  readonly policy: RetryPolicy;
  private closed = false;
  private slept = 0;
  private waits = 0;
  private requested = 0;
  constructor(
    private parent: AbortSignal | undefined,
    timeout: number | undefined,
    policy: RetryPolicy,
  ) {
    this.totalMs = millis(timeout, 30000);
    const limit = policy.maxRetryElapsedMs ?? 10000;
    this.policy = {
      ...policy,
      maxRetryElapsedMs: Number.isFinite(limit)
        ? Math.max(0, Math.floor(Math.min(this.totalMs, limit, 120000)))
        : 0,
    };
    this.signal = parent ? AbortSignal.any([this.owner.signal, parent]) : this.owner.signal;
    this.timer = setTimeout(() => this.expire(), this.totalMs);
  }
  private expire() {
    this.owner.abort(new Error('Provider request timed out'));
  }
  get elapsed() {
    return Math.max(0, performance.now() - this.began);
  }
  get cancelled() {
    return !!this.parent?.aborted;
  }
  get remaining() {
    return Math.max(0, Math.floor(this.totalMs - this.elapsed));
  }
  get expired() {
    return this.owner.signal.aborted && !this.closed;
  }
  admit() {
    if (this.closed) throw Error('Provider request already closed');
    if (this.elapsed >= this.totalMs) this.expire();
    this.signal.throwIfAborted();
    return Math.max(1, this.remaining);
  }
  async pause(delay: number, custom?: (ms: number, signal?: AbortSignal) => Promise<void>) {
    this.admit();
    const remaining = this.policy.maxRetryElapsedMs! - this.elapsed;
    if (delay >= remaining || !Number.isFinite(delay) || delay < 0) return false;
    this.waits++;
    this.requested += delay;
    const start = performance.now();
    const timeout = new AbortController();
    const combined = AbortSignal.any([this.signal, timeout.signal]);
    const timer =
      this.policy.maxRetryElapsedMs! < this.totalMs
        ? setTimeout(() => timeout.abort(), Math.ceil(remaining))
        : undefined;
    try {
      if (custom) await waitFor(custom(delay, this.parent), combined);
      else await sleep(delay, undefined, { signal: combined });
      this.admit();
      return this.elapsed < this.policy.maxRetryElapsedMs!;
    } catch (cause) {
      this.signal.throwIfAborted();
      if (timeout.signal.aborted) return false;
      throw cause;
    } finally {
      clearTimeout(timer);
      timeout.abort();
      this.slept += Math.max(0, performance.now() - start);
    }
  }
  snapshot() {
    return {
      elapsedMs: Math.round(this.elapsed),
      timeoutMs: this.totalMs,
      backoffMs: Math.round(this.slept),
      requestedMs: this.requested,
      waits: this.waits,
      expired: this.expired,
      cancelled: this.cancelled,
    };
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    this.owner.abort();
  }
}
