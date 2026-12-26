import { channel } from 'node:diagnostics_channel';
import type { AssistantMessage } from '@earendil-works/pi-ai';
import type { AuxiliaryAttempt } from './attempt';
import type { AuxiliaryDeadline } from './deadline';
import type { decideResend } from '../resend';
interface Scope {
  scope: 'memory' | 'title';
  sessionId: string;
  turnId: string;
}
const calls = channel('nisyro.agent.auxiliary.call');
type Outcome = Awaited<ReturnType<AuxiliaryAttempt['run']>>;
class Tokens {
  private prompt = 0;
  private output = 0;
  private cached = 0;
  private invalid = 0;
  private read(value: number) {
    if (Number.isSafeInteger(value) && value >= 0) return value;
    this.invalid++;
    return 0;
  }
  accept(message: AssistantMessage) {
    const { usage } = message;
    const cached = this.read(usage.cacheRead);
    this.cached += cached;
    this.prompt += this.read(usage.input) + this.read(usage.cacheWrite) + cached;
    this.output += this.read(usage.output);
  }
  snapshot() {
    return { prompt: this.prompt, output: this.output, cached: this.cached, invalid: this.invalid };
  }
}
export class AuxiliaryAccounting {
  private all = new Tokens();
  private discarded = new Tokens();
  private attempts = 0;
  private finished = false;
  private hidden = 0;
  private scheduled = 0;
  private responses = 0;
  private blocked = 0;
  private headers = 0;
  private delays = 0;
  private bytes = 0;
  private frames = 0;
  private firstOutput?: number;
  private last?: AssistantMessage;
  private reason?: string;
  constructor(private readonly scope: Scope) {}
  start() {
    this.attempts++;
    return this.attempts;
  }
  observe(result: Outcome, decision: ReturnType<typeof decideResend>, elapsed: number) {
    const { message, evidence } = result;
    this.last = message;
    this.all.accept(message);
    if (message.stopReason === 'aborted' || message.stopReason === 'error')
      this.discarded.accept(message);
    this.frames += evidence.frames;
    this.bytes += evidence.bytes;
    if (evidence.bytes)
      this.firstOutput ??= Math.max(0, elapsed - evidence.elapsedMs + (evidence.firstEventMs ?? 0));
    this.responses += evidence.dispatch.responses.received;
    this.blocked += evidence.dispatch.ownership.rejected;
    if (decision.action === 'retry') {
      this.scheduled++;
      this.delays += decision.delayMs;
      if (decision.source === 'header') this.headers++;
      this.hidden++;
    } else this.reason = decision.reason;
  }
  finish(message: AssistantMessage, budget: AuxiliaryDeadline) {
    if (this.finished) return;
    this.finished = true;
    if (this.last !== message) {
      this.all.accept(message);
      if (message.stopReason === 'error' || message.stopReason === 'aborted')
        this.discarded.accept(message);
    }
    if (!calls.hasSubscribers) return;
    const { sessionId, turnId, scope } = this.scope;
    calls.publish({
      scope,
      sessionId,
      turnId,
      reason: message.stopReason,
      decision: this.reason,
      attempts: this.attempts,
      suppressedFailures: Math.min(this.hidden, Math.max(0, this.attempts - 1)),
      recovered: this.attempts > 1 && message.stopReason === 'stop',
      responses: this.responses,
      rejectedCallbacks: this.blocked,
      frames: this.frames,
      bytes: this.bytes,
      firstOutputMs: this.firstOutput === undefined ? undefined : Math.round(this.firstOutput),
      scheduled: this.scheduled,
      retryHeaders: this.headers,
      delayMs: this.delays,
      usage: this.all.snapshot(),
      discarded: this.discarded.snapshot(),
      timing: budget.snapshot(),
    });
  }
}
