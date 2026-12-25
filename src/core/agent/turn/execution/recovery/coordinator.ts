import { channel } from 'node:diagnostics_channel';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import {
  RecoveryPolicy,
  interruption,
  type RecoveryState,
  type Retry,
  type StopCause,
  type RetryCause,
} from './policy';
const events = channel('nisyro.agent.turn.recovery');
interface Hooks {
  read: () => RecoveryState;
  review: (
    reply: Extract<AgentMessage, { role: 'assistant' }>,
    active: boolean,
  ) => Promise<string | undefined>;
  send: (proposal: Retry) => Promise<void>;
  turnId: string;
  sessionId?: string;
}
interface Attempt {
  cause: RetryCause;
  durationMs: number;
  outcome: 'advanced' | 'superseded' | 'failed' | 'unchanged';
}
export class RecoveryCoordinator {
  private readonly policy = new RecoveryPolicy();
  private readonly attempts: Attempt[] = [];
  private readonly observed = new Set<AgentMessage>();
  private active = false;
  private closed = false;
  private reviews = 0;
  private reviewMs = 0;
  private started = 0;
  private reason: StopCause = 'failed';
  constructor(
    private readonly host: Hooks,
    private readonly now: () => number = () => performance.now(),
  ) {}
  private async advance(proposal: Retry, previous: AgentMessage | undefined) {
    const before = this.host.read();
    const stopped = interruption(before);
    if (stopped) return stopped;
    if (before.reply !== previous) return 'replaced';
    this.policy.consume(proposal.cause);
    const started = this.now();
    const attempt: Attempt = { cause: proposal.cause, durationMs: 0, outcome: 'failed' };
    this.attempts.push(attempt);
    try {
      await this.host.send(proposal);
      const after = this.host.read();
      const interrupted = interruption(after);
      if (interrupted) {
        attempt.outcome = 'superseded';
        return interrupted;
      }
      if (!after.reply || after.reply === previous || this.observed.has(after.reply)) {
        attempt.outcome = 'unchanged';
        return 'unchanged';
      }
      attempt.outcome = 'advanced';
      return undefined;
    } finally {
      attempt.durationMs = Math.max(0, Math.round(this.now() - started));
    }
  }
  private async run(): Promise<StopCause> {
    for (;;) {
      const state = { ...this.host.read() };
      let decision = this.policy.next(state);
      if (decision.kind === 'stop') return decision.reason;
      if (state.reply) {
        if (this.observed.has(state.reply)) return 'unchanged';
        this.observed.add(state.reply);
      }
      if (decision.kind === 'review') {
        const started = this.now();
        this.reviews++;
        let content: string | undefined;
        try {
          content = await this.host.review(decision.reply, decision.active);
        } finally {
          this.reviewMs += Math.max(0, this.now() - started);
        }
        const current = this.host.read();
        if (current.reply !== state.reply) return 'replaced';
        decision = this.policy.followUp(current, content);
        if (decision.kind === 'stop') return decision.reason;
      }
      const result = await this.advance(decision, state.reply);
      if (result) return result;
    }
  }
  async settle() {
    if (this.closed || this.active) throw Error('Turn recovery already started');
    this.active = true;
    this.started = this.now();
    try {
      this.reason = await this.run();
      return this.reason;
    } finally {
      this.active = false;
      this.closed = true;
      if (events.hasSubscribers)
        events.publish({
          sessionId: this.host.sessionId,
          turnId: this.host.turnId,
          ...this.snapshot(),
        });
    }
  }
  snapshot() {
    return {
      reason: this.reason,
      budget: this.policy.snapshot(),
      attempts: this.attempts.map((item) => ({ ...item })),
      reviews: this.reviews,
      reviewMs: Math.round(this.reviewMs),
      elapsedMs: Math.max(0, Math.round(this.now() - this.started)),
    };
  }
}
