import { channel } from 'node:diagnostics_channel';
const events = channel('nisyro.agent.turn.capture');
export type CaptureMode = 'remote' | 'child' | 'chat' | 'project';
interface CaptureInput<T> {
  sessionId: string;
  turnId: string;
  mode: CaptureMode;
  remoteReason: string;
  startChat: () => Promise<unknown>;
  baseline: () => Promise<T>;
  save: (value: T) => Promise<unknown>;
  onSaveError: (error: unknown) => void;
}
interface FinishInput<T> {
  chat: boolean;
  remote: boolean;
  child: boolean;
  endChat: () => Promise<unknown>;
  endProject: () => Promise<unknown>;
  freezeChat: (problem?: string) => Promise<unknown>;
  freezeProject: (before: T | null, problem?: string) => Promise<unknown>;
}
function reason(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
export class TurnCapture<T> {
  private pending?: Promise<void>;
  private settling?: Promise<string | undefined>;
  private saved: T | null = null;
  private problem?: string;
  private started = 0;
  private captured = 0;
  private savedBaseline = false;
  constructor(private readonly plan: CaptureInput<T>) {}
  start() {
    if (!this.pending) this.pending = this.prepare();
    return this.pending;
  }
  private async prepare() {
    const { mode } = this.plan;
    this.started = performance.now();
    try {
      switch (mode) {
        case 'remote':
          this.problem = this.plan.remoteReason;
          break;
        case 'child':
          break;
        case 'chat':
          await this.plan.startChat();
          break;
        case 'project': {
          const before = await this.plan.baseline();
          this.saved = before;
          try {
            await this.plan.save(before);
            this.savedBaseline = true;
          } catch (error) {
            this.plan.onSaveError(error);
          }
          break;
        }
      }
    } catch (error) {
      this.problem = reason(error);
    } finally {
      this.captured = performance.now();
    }
  }
  settle(input: FinishInput<T>) {
    if (!this.settling) this.settling = this.finish(input);
    return this.settling;
  }
  private async finish(input: FinishInput<T>) {
    const started = performance.now();
    let failure: string | undefined;
    let final = false;
    try {
      await this.start();
      try {
        if (input.chat) await input.endChat();
        else if (!input.remote) await input.endProject();
      } catch (error) {
        failure = reason(error);
      }
      const issue = this.problem ?? failure;
      if (input.chat) {
        await input.freezeChat(issue);
        final = true;
      } else if (!input.child) {
        await input.freezeProject(this.saved, issue);
        final = true;
      }
    } catch (error) {
      failure = reason(error);
    } finally {
      this.saved = null;
      if (events.hasSubscribers)
        events.publish({
          sessionId: this.plan.sessionId,
          turnId: this.plan.turnId,
          mode: this.plan.mode,
          baselineMs: Math.round(this.captured - this.started),
          save: this.savedBaseline,
          unavailable: this.problem !== undefined,
          final,
          failed: failure !== undefined,
          settlementMs: Math.round(performance.now() - started),
        });
    }
    return failure;
  }
}
