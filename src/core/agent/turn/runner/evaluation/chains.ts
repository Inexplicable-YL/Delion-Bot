import type { AttemptOutcome, MediaStrategy } from '../attempts';
import { Distribution } from '../activity';
type Reason = AttemptOutcome['reason'];
interface Chain {
  started: number;
  attempts: number;
  pending: boolean;
  sent: number;
  retries: number;
  next?: MediaStrategy;
  firstOutput?: number;
  bytes: number;
  discarded: number;
}
const thresholds = [50, 100, 250, 500, 1000, 2000, 5000, 10000, 30000, 60000, 120000, 300000];
function succeeded(reason: Reason) {
  return reason === 'stop' || reason === 'toolUse';
}
export class RequestChains {
  private pending = new Map<object, Chain>();
  private completed = new WeakSet<object>();
  private requests = 0;
  private settled = 0;
  private dropped = 0;
  private irregular = 0;
  private retried = 0;
  private resends = 0;
  private recovered = 0;
  private exhausted = 0;
  private interrupted = 0;
  private skipped = 0;
  private peak = 0;
  private maxAttempts = 0;
  private bytes = 0;
  private discarded = 0;
  private longestRetry = 0;
  private reasons = new Map<Reason, number>();
  private duration = new Distribution(thresholds);
  private firstOutput = new Distribution(thresholds);
  private recovery = new Distribution(thresholds);
  begin(identity: object, now: number) {
    if (this.completed.has(identity)) {
      this.irregular++;
      return;
    }
    let entry = this.pending.get(identity);
    if (!entry) {
      if (this.pending.size >= 256) {
        this.dropped++;
        return;
      }
      entry = {
        started: now,
        attempts: 0,
        sent: 0,
        pending: false,
        retries: 0,
        bytes: 0,
        discarded: 0,
      };
      this.pending.set(identity, entry);
      this.requests++;
      this.peak = Math.max(this.peak, this.pending.size);
    } else if (entry.pending || !entry.next) {
      this.irregular++;
      return;
    }
    entry.pending = true;
    entry.attempts++;
    this.maxAttempts = Math.max(this.maxAttempts, entry.attempts);
    return (event: AttemptOutcome, sent: boolean, at: number) =>
      this.end(identity, entry, event, sent, at, now);
  }
  private end(
    identity: object,
    entry: Chain,
    event: AttemptOutcome,
    sent: boolean,
    now: number,
    started: number,
  ) {
    if (this.pending.get(identity) !== entry || !entry.pending) return;
    entry.pending = false;
    if (sent) entry.sent++;
    if (entry.next !== event.mediaFallback) this.irregular++;
    if (sent && entry.next) {
      entry.retries++;
      this.resends++;
      if (entry.retries === 1) this.retried++;
    }
    const bytes = event.requestBytes;
    if (sent && bytes !== undefined && bytes > 0 && Number.isSafeInteger(bytes))
      entry.bytes += bytes;
    if (event.firstOutputMs !== undefined && Number.isFinite(event.firstOutputMs))
      entry.firstOutput ??= started + Math.max(0, event.firstOutputMs);
    if (event.retry && sent && event.reason === 'error') {
      entry.next = event.retry;
      entry.discarded += Math.max(0, now - started);
      return;
    }
    this.pending.delete(identity);
    this.completed.add(identity);
    this.settled++;
    const elapsed = Math.max(0, now - entry.started);
    this.duration.record(elapsed);
    if (entry.firstOutput !== undefined)
      this.firstOutput.record(Math.min(elapsed, Math.max(0, entry.firstOutput - entry.started)));
    this.reasons.set(event.reason, (this.reasons.get(event.reason) ?? 0) + 1);
    this.bytes += entry.bytes;
    this.discarded += entry.discarded;
    if (!entry.sent) this.skipped++;
    if (!entry.next) return;
    this.longestRetry = Math.max(this.longestRetry, elapsed);
    if (!sent || event.reason === 'steered' || event.reason === 'aborted') this.interrupted++;
    else if (succeeded(event.reason)) {
      this.recovered++;
      this.recovery.record(elapsed);
    } else this.exhausted++;
  }
  snapshot() {
    let awaitingRetry = 0;
    let awaitingResponse = 0;
    let pendingBytes = 0;
    for (const chain of this.pending.values()) {
      if (chain.pending) awaitingResponse++;
      else awaitingRetry++;
      pendingBytes += chain.bytes;
    }
    return {
      requests: this.requests,
      settled: this.settled,
      peak: this.peak,
      skipped: this.skipped,
      maxAttempts: this.maxAttempts,
      open: this.pending.size,
      awaitingRetry,
      awaitingResponse,
      dropped: this.dropped,
      irregular: this.irregular,
      outcomes: Object.fromEntries(this.reasons),
      payloadBytes: this.bytes,
      pendingBytes,
      retries: {
        requests: this.retried,
        resends: this.resends,
        recovered: this.recovered,
        exhausted: this.exhausted,
        interrupted: this.interrupted,
        longestMs: Math.round(this.longestRetry),
        discardedMs: Math.round(this.discarded),
      },
      timing: {
        duration: this.duration.snapshot(),
        firstOutput: this.firstOutput.snapshot(),
        recovery: this.recovery.snapshot(),
      },
    };
  }
}
