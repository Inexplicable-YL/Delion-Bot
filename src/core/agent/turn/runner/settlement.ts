import { channel } from 'node:diagnostics_channel';
const events = channel('nisyro.agent.turn.settlement');
export type SettlementStage =
  | 'steering'
  | 'session_file'
  | 'activity'
  | 'event'
  | 'publish'
  | 'notification'
  | 'question'
  | 'finalize'
  | 'inputs'
  | 'turn'
  | 'clock'
  | 'goal'
  | 'capture'
  | 'tools'
  | 'snapshot'
  | 'queue'
  | 'archive'
  | 'attachments'
  | 'thinking'
  | 'stopped'
  | 'notice'
  | 'compaction'
  | 'hooks'
  | 'close'
  | 'release'
  | 'checkpoint'
  | 'dispose'
  | 'delivery'
  | 'report';
interface Step {
  stage: SettlementStage;
  start: number;
  status: 'running' | 'ok' | 'failed';
  duration: number;
}
interface Failure {
  stage: SettlementStage;
  error: unknown;
}
interface Context {
  sessionId: string;
  turnId: string;
  current: () => boolean;
  release: () => void;
  finish: () => void;
  report: () => void;
}
export class TurnSettlement {
  private readonly failures: Failure[] = [];
  private readonly stages = new Map<SettlementStage, Step>();
  private released = false;
  private finished = false;
  private readonly start = performance.now();
  constructor(private readonly options: Context) {}
  private begin(stage: SettlementStage) {
    if (this.finished || this.stages.has(stage))
      throw new Error('Duplicate turn settlement stage: ' + stage);
    const step: Step = { stage, status: 'running', start: performance.now(), duration: 0 };
    this.stages.set(stage, step);
    return step;
  }
  private complete(step: Step, status: 'ok' | 'failed') {
    step.status = status;
    step.duration = Math.round(performance.now() - step.start);
  }
  private failed(step: Step, error: unknown) {
    this.failures.push({ stage: step.stage, error });
    this.complete(step, 'failed');
  }
  record(stage: SettlementStage, work: () => void) {
    const step = this.begin(stage);
    try {
      work();
      this.complete(step, 'ok');
      return true;
    } catch (error) {
      this.failed(step, error);
      return false;
    }
  }
  async perform(stage: SettlementStage, work: () => Promise<unknown> | undefined) {
    const step = this.begin(stage);
    try {
      await work();
      this.complete(step, 'ok');
      return true;
    } catch (error) {
      this.failed(step, error);
      return false;
    }
  }
  did(stage: SettlementStage) {
    return this.stages.has(stage);
  }
  interrupt(error: unknown) {
    this.failures.push({ stage: 'delivery', error });
  }
  release() {
    if (this.released) return;
    this.released = true;
    this.record('release', () => {
      if (this.options.current()) this.options.release();
    });
  }
  finish(primaryFailure: boolean) {
    if (this.finished) return;
    this.release();
    this.record('finalize', this.options.finish);
    this.record('report', this.options.report);
    this.finished = true;
    this.publish(primaryFailure);
    if (!primaryFailure && this.failures.length) throw this.failures[0]!.error;
  }
  private publish(primaryFailure: boolean) {
    if (!events.hasSubscribers) return;
    const { sessionId, turnId } = this.options;
    events.publish({
      sessionId,
      turnId,
      primaryFailure,
      elapsedMs: Math.round(performance.now() - this.start),
      failures: this.failures.map((f) => f.stage),
      stages: Array.from(this.stages.values(), ({ stage, status, duration }) => ({
        stage,
        status,
        duration,
      })),
    });
  }
}
