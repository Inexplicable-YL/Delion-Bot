import { RequestChains } from './evaluation/chains';
import { DispatchSummary } from './evaluation/dispatch';
import type { DispatchEvidence } from '../provider/dispatch/transaction';
import type { OutputWriter } from '../execution/output-writer';
import type { AssistantMessage } from '@earendil-works/pi-ai';
import type { Failure } from '../../stream/stream-failure';
import { Distribution } from './activity';
import type { MediaRemoval } from '../provider/rejected-media-retry';
export interface AttemptScope {
  sessionId?: string;
  turnId?: string;
}
export type MediaStrategy = 'reduce' | 'omit' | MediaRemoval;
export interface AttemptOutcome {
  reason: AssistantMessage['stopReason'] | 'steered';
  usage: Pick<AssistantMessage['usage'], 'input' | 'output' | 'cacheRead' | 'cacheWrite'>;
  status?: number;
  failure?: Failure;
  retry?: MediaStrategy;
  mediaFallback?: MediaStrategy;
  images: number;
  omitted: number;
  remembered: number;
  requestBytes?: number;
  firstOutputMs?: number;
  headerWaitMs?: number;
  gapMs: number;
  dispatch?: DispatchEvidence;
  delivery?: OutputWriter['stats'];
}
const thresholds = [
  10, 25, 50, 100, 250, 500, 1000, 2000, 5000, 10000, 30000, 60000, 120000, 300000,
];
function amount(value: number) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}
class TokenLedger {
  private input = 0;
  private output = 0;
  private cacheRead = 0;
  private cacheWrite = 0;
  add(usage: AttemptOutcome['usage']) {
    this.input += amount(usage.input);
    this.output += amount(usage.output);
    this.cacheRead += amount(usage.cacheRead);
    this.cacheWrite += amount(usage.cacheWrite);
  }
  snapshot() {
    return {
      input: this.input,
      output: this.output,
      cacheRead: this.cacheRead,
      cacheWrite: this.cacheWrite,
      total: this.input + this.output + this.cacheRead + this.cacheWrite,
    };
  }
}
class AttemptGroup {
  readonly chains = new RequestChains();
  readonly dispatch = new DispatchSummary();
  private started = 0;
  private terminal = 0;
  private failed = 0;
  private cancelled = 0;
  private redirected = 0;
  private partial = 0;
  private completed = 0;
  private retryable = 0;
  private retried = 0;
  private retrySuccess = 0;
  private rejected = 0;
  private rejectedBudget = 0;
  private usage = new TokenLedger();
  private discardedUsage = new TokenLedger();
  private retryUsage = new TokenLedger();
  private headers = new Distribution(thresholds);
  private firstOutput = new Distribution(thresholds);
  private duration = new Distribution(thresholds);
  private quiet = new Distribution(thresholds);
  private failures = new Map<Failure, number>();
  private statuses = new Map<number, number>();
  private scheduled = new Map<MediaStrategy, number>();
  private attempted = new Map<MediaStrategy, number>();
  private imageCount = 0;
  private omittedCount = 0;
  private learned = 0;
  private requestBytes = 0;
  private bodyCount = 0;
  private largestBody = 0;
  start() {
    this.started++;
  }
  reject(budget: boolean) {
    this.rejected++;
    if (budget) this.rejectedBudget++;
  }
  settle(event: AttemptOutcome, ms: number) {
    this.terminal++;
    this.duration.record(ms);
    this.usage.add(event.usage);
    if (event.firstOutputMs !== undefined) this.firstOutput.record(event.firstOutputMs);
    if (event.headerWaitMs !== undefined) this.headers.record(event.headerWaitMs);
    this.quiet.record(event.gapMs);
    const status = event.status;
    if (status !== undefined && Number.isInteger(status) && status >= 100 && status <= 599)
      this.statuses.set(status, (this.statuses.get(status) ?? 0) + 1);
    if (
      event.requestBytes !== undefined &&
      Number.isSafeInteger(event.requestBytes) &&
      event.requestBytes >= 0
    ) {
      this.requestBytes += event.requestBytes;
      this.bodyCount++;
      this.largestBody = Math.max(this.largestBody, event.requestBytes);
    }
    this.imageCount += amount(event.images);
    this.omittedCount += amount(event.omitted);
    this.learned += amount(event.remembered);
    if (event.retry) {
      this.retryable++;
      this.scheduled.set(event.retry, (this.scheduled.get(event.retry) ?? 0) + 1);
    }
    if (event.mediaFallback) {
      this.retried++;
      this.retryUsage.add(event.usage);
      this.attempted.set(event.mediaFallback, (this.attempted.get(event.mediaFallback) ?? 0) + 1);
    }
    switch (event.reason) {
      case 'error': {
        this.failed++;
        const kind = event.failure ?? 'unknown';
        this.failures.set(kind, (this.failures.get(kind) ?? 0) + 1);
        this.discardedUsage.add(event.usage);
        break;
      }
      case 'aborted':
        this.cancelled++;
        this.discardedUsage.add(event.usage);
        break;
      case 'steered':
        this.redirected++;
        this.discardedUsage.add(event.usage);
        break;
      case 'toolUse':
      case 'stop':
        this.completed++;
        if (event.mediaFallback) this.retrySuccess++;
        break;
      default:
        this.partial++;
    }
  }
  snapshot() {
    return {
      chains: this.chains.snapshot(),
      dispatch: this.dispatch.snapshot(),
      sent: this.started,
      settled: this.terminal,
      open: this.started - this.terminal,
      notSent: this.rejected,
      deniedByMeter: this.rejectedBudget,
      completed: this.completed,
      partial: this.partial,
      cancelled: this.cancelled,
      steered: this.redirected,
      failed: this.failed,
      failures: Object.fromEntries(this.failures),
      statuses: Object.fromEntries(this.statuses),
      usage: this.usage.snapshot(),
      discardedUsage: this.discardedUsage.snapshot(),
      media: {
        images: this.imageCount,
        omitted: this.omittedCount,
        remembered: this.learned,
        scheduled: this.retryable,
        resent: this.retried,
        recovered: this.retrySuccess,
        strategies: Object.fromEntries(this.scheduled),
        dispatched: Object.fromEntries(this.attempted),
        resendUsage: this.retryUsage.snapshot(),
      },
      payload: { count: this.bodyCount, bytes: this.requestBytes, largest: this.largestBody },
      timing: {
        headers: this.headers.snapshot(),
        firstOutput: this.firstOutput.snapshot(),
        duration: this.duration.snapshot(),
        longestSilence: this.quiet.snapshot(),
      },
    };
  }
}
export class AttemptLedger {
  private main = new AttemptGroup();
  private compaction = new AttemptGroup();
  private closed = false;
  private active = 0;
  private peak = 0;
  private since = 0;
  private busy = 0;
  private work = 0;
  constructor(private clock: () => number = () => performance.now()) {}
  begin(summary: boolean, chain?: object) {
    if (this.closed) return;
    const group = summary ? this.compaction : this.main;
    const end = chain ? group.chains.begin(chain, this.clock()) : undefined;
    let sentAt: number | undefined;
    let settled = false;
    let metering = false;
    return {
      metering: () => {
        if (!this.closed && !settled && sentAt === undefined) metering = true;
      },
      dispatch: () => {
        if (this.closed || settled || sentAt !== undefined) return;
        sentAt = this.clock();
        if (!this.active) this.since = sentAt;
        this.active++;
        this.peak = Math.max(this.active, this.peak);
        group.start();
      },
      finish: (event: AttemptOutcome) => {
        if (this.closed || settled) return;
        settled = true;
        end?.(event, sentAt !== undefined, this.clock());
        group.dispatch.record(event);
        if (sentAt === undefined) {
          group.reject(metering && event.reason === 'error');
          return;
        }
        const now = this.clock();
        const duration = Math.max(0, now - sentAt);
        this.work += duration;
        this.active--;
        if (!this.active) this.busy += Math.max(0, now - this.since);
        group.settle(event, duration);
      },
    };
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    const tail = this.active ? Math.max(0, this.clock() - this.since) : 0;
    return {
      main: this.main.snapshot(),
      compaction: this.compaction.snapshot(),
      peakConcurrent: this.peak,
      busyMs: Math.round(this.busy + tail),
      settledWorkMs: Math.round(this.work),
    };
  }
}
const ledgers = new Map<string, Map<string, AttemptLedger>>();
export function registerAttempts(identity: Required<AttemptScope>, ledger: AttemptLedger) {
  const { sessionId, turnId } = identity;
  const turns = ledgers.get(sessionId) ?? new Map<string, AttemptLedger>();
  turns.set(turnId, ledger);
  ledgers.set(sessionId, turns);
  return () => {
    if (turns.get(turnId) !== ledger) return;
    turns.delete(turnId);
    if (!turns.size && ledgers.get(sessionId) === turns) ledgers.delete(sessionId);
  };
}
export function routeAttempt(scope: AttemptScope | undefined, summary: boolean, chain?: object) {
  const session = scope?.sessionId;
  const turn = scope?.turnId;
  if (!session || !turn) return;
  return ledgers.get(session)?.get(turn)?.begin(summary, chain);
}
