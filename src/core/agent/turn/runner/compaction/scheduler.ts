import { isSummaryFailure } from '../../../context/compaction';
import {
  pressurePlan,
  interrupted,
  type Checkpoint,
  type Lifecycle,
  type Operation,
  type Pressure,
  type SkipReason,
  type Strategy,
} from './policy';
interface Runtime {
  lifecycle: () => Lifecycle;
  usage: () => Pressure | undefined;
  revision: () => string;
  progress: (threshold: number) => boolean;
  enter: () => () => void;
  warm: () => boolean;
  run: (trim: boolean) => Promise<unknown>;
  error: (error: unknown) => void;
}
type Resolution = 'skipped' | 'completed' | 'failed' | 'cancelled' | 'recovered' | 'scheduled';
interface Evidence {
  phase: Checkpoint;
  strategy?: Strategy;
  outcome: Resolution;
  reason?: SkipReason;
  threshold?: number;
  tokensBefore?: number;
  tokensAfter?: number;
  releasedTokens?: number;
  remaining?: number;
  changed?: boolean;
  fallback?: boolean;
  elapsedMs: number;
}
function cancelled(error: unknown) {
  return (
    error instanceof Error &&
    (error.name === 'AbortError' || /Compaction cancelled/i.test(error.message))
  );
}
function noProgress(error: unknown) {
  return error instanceof Error && /Nothing to compact|Already compacted/i.test(error.message);
}
export class CompactionScheduler {
  private busy = false;
  private last?: { revision: string; strategy: Strategy };
  private readonly attempts: Evidence[] = [];
  private discarded = 0;
  constructor(
    private readonly runtime: Runtime,
    private readonly clock: () => number = () => performance.now(),
  ) {}
  snapshot() {
    return { attempts: this.attempts.map((item) => ({ ...item })), discarded: this.discarded };
  }
  private record(item: Evidence) {
    if (this.attempts.length >= 8) {
      this.attempts.shift();
      this.discarded++;
    }
    this.attempts.push(item);
  }
  private skip(record: Evidence, reason: SkipReason) {
    record.outcome = reason === 'cancelled' || reason === 'superseded' ? 'cancelled' : 'skipped';
    record.reason = reason;
  }
  private after(record: Evidence, revision: string) {
    const current = this.runtime.revision();
    record.changed = current !== revision;
    const usage = this.runtime.usage();
    if (usage?.tokens != null && Number.isFinite(usage.tokens) && usage.tokens >= 0) {
      record.tokensAfter = usage.tokens;
      if (record.tokensBefore !== undefined)
        record.releasedTokens = record.tokensBefore - usage.tokens;
    }
  }
  private async compact(
    record: Evidence,
    plan: Exclude<Operation, { action: 'skip' }>,
    revision: string,
  ) {
    const runtime = this.runtime;
    const release = runtime.enter();
    try {
      const stopped = interrupted(runtime.lifecycle(), record.phase);
      if (stopped) return this.skip(record, stopped);
      if (runtime.revision() !== revision) return this.skip(record, 'superseded');
      let recovered = false;
      try {
        await runtime.run(plan.action === 'trim');
      } catch (error) {
        const stop = interrupted(runtime.lifecycle(), record.phase);
        if (stop) return this.skip(record, stop);
        if (
          plan.action !== 'summarize' ||
          !(error instanceof Error) ||
          !isSummaryFailure(error.message)
        )
          throw error;
        if (runtime.revision() !== revision) return this.skip(record, 'superseded');
        record.fallback = true;
        await runtime.run(true);
        recovered = true;
      }
      const stop = interrupted(runtime.lifecycle(), record.phase);
      if (stop) return this.skip(record, stop);
      this.last = { revision, strategy: plan.action };
      record.outcome = recovered ? 'recovered' : 'completed';
      this.after(record, revision);
    } finally {
      release();
    }
  }
  async evaluate(phase: Checkpoint) {
    const record: Evidence = { phase, outcome: 'skipped', elapsedMs: 0 };
    const start = this.clock();
    if (this.busy) {
      this.skip(record, 'in_progress');
      this.record(record);
      return;
    }
    this.busy = true;
    try {
      const life = this.runtime.lifecycle();
      const stop = interrupted(life, phase);
      if (stop) return this.skip(record, stop);
      if (life.busy) return this.skip(record, 'in_progress');
      const usage = this.runtime.usage();
      const plan = pressurePlan(phase, life, usage);
      if (plan.action === 'skip') return this.skip(record, plan.reason);
      record.strategy = plan.action;
      record.threshold = plan.threshold;
      record.tokensBefore = plan.tokens;
      record.remaining = plan.available;
      const revision = this.runtime.revision();
      if (
        this.last?.revision === revision &&
        (this.last.strategy === plan.action || this.last.strategy !== 'precompute')
      )
        return this.skip(record, 'unchanged');
      if (!this.runtime.progress(plan.threshold)) return this.skip(record, 'insufficient_progress');
      if (plan.action === 'precompute') {
        if (!this.runtime.warm()) return this.skip(record, 'unavailable');
        this.last = { revision, strategy: 'precompute' };
        record.outcome = 'scheduled';
        return;
      }
      await this.compact(record, plan, revision);
    } catch (error) {
      if (cancelled(error)) return this.skip(record, 'cancelled');
      if (noProgress(error)) return this.skip(record, 'insufficient_progress');
      record.outcome = 'failed';
      this.runtime.error(error);
    } finally {
      this.busy = false;
      record.elapsedMs = Math.max(0, Math.round(this.clock() - start));
      this.record(record);
    }
  }
}
