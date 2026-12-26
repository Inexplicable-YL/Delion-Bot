import { channel } from 'node:diagnostics_channel';
import type { ProgramScheduler } from './scheduler';
const reports = channel('nisyro.agent.program.execution');
type Outcome =
  | 'completed'
  | 'failed'
  | 'unawaited'
  | 'cancelled'
  | 'timeout'
  | 'terminated'
  | 'protocol'
  | 'exit';
export class ProgramReport {
  private started = performance.now();
  private firstBatch?: number;
  private finished?: number;
  private queue?: ReturnType<ProgramScheduler['snapshot']>;
  private outcome: Outcome = 'failed';
  private batches = 0;
  private inputBytes = 0;
  private outputBytes = 0;
  private invalid = 0;
  private refused = 0;
  private failed = 0;
  private repaired = 0;
  constructor(
    private session: string,
    private parent: string,
    private maximum: number,
  ) {}
  batch() {
    this.batches++;
    this.firstBatch ??= performance.now();
  }
  request(text: string) {
    this.inputBytes += Buffer.byteLength(text);
  }
  result(text: string, error: boolean) {
    this.outputBytes += Buffer.byteLength(text);
    if (error) this.failed++;
  }
  repair() {
    this.repaired++;
  }
  refuse(invalid: boolean) {
    if (invalid) this.invalid++;
    else this.refused++;
  }
  stop(outcome: Outcome, scheduler: ProgramScheduler) {
    if (this.finished !== undefined) return;
    this.finished = performance.now();
    this.outcome = outcome;
    this.queue = scheduler.snapshot();
  }
  publish(drained: boolean) {
    if (!reports.hasSubscribers) return;
    const now = performance.now();
    reports.publish({
      sessionId: this.session,
      toolCallId: this.parent,
      maximum: this.maximum,
      batches: this.batches,
      elapsedMs: Math.round((this.finished ?? now) - this.started),
      firstBatchMs:
        this.firstBatch === undefined ? undefined : Math.round(this.firstBatch - this.started),
      cleanupMs: Math.round(now - (this.finished ?? now)),
      drained,
      outcome: this.outcome,
      argumentBytes: this.inputBytes,
      replyBytes: this.outputBytes,
      invalid: this.invalid,
      unavailable: this.refused,
      failed: this.failed,
      repaired: this.repaired,
      scheduling: this.queue,
    });
  }
}
