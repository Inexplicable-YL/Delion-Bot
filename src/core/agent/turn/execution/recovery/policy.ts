import type { AgentMessage } from '@earendil-works/pi-agent-core';
import {
  decideOutputLimitRecovery,
  emptyReply,
  EMPTY_REPLY_REMINDER,
  OUTPUT_BUDGET_RETRIES,
} from '../../../context/output-limit';
export type RetryCause = 'truncated_call' | 'reasoning' | 'empty' | 'hook';
export type StopCause =
  | 'cancelled'
  | 'runaway'
  | 'goal'
  | 'halted'
  | 'replaced'
  | 'waiting'
  | 'no_reply'
  | 'terminal'
  | 'tool_call'
  | 'complete'
  | 'budget'
  | 'unchanged'
  | 'failed';
export interface RecoveryState {
  reply: AgentMessage | undefined;
  cancelled: boolean;
  runaway: boolean;
  limited: boolean;
  halted: boolean;
  waiting: boolean;
  hooks: boolean;
  current: boolean;
}
export interface Retry {
  kind: 'retry';
  cause: RetryCause;
  content: string;
  customType: string;
}
interface Stop {
  kind: 'stop';
  reason: StopCause;
}
interface Review {
  kind: 'review';
  active: boolean;
  reply: Extract<AgentMessage, { role: 'assistant' }>;
}
export type Decision = Retry | Stop | Review;
export interface Limits {
  output: number;
  empty: number;
  followUp: number;
  total: number;
}
export const limits: Readonly<Limits> = Object.freeze({
  output: OUTPUT_BUDGET_RETRIES,
  empty: 1,
  followUp: 2,
  total: OUTPUT_BUDGET_RETRIES + 3,
});
export function interruption(state: RecoveryState): StopCause | undefined {
  if (!state.current) return 'replaced';
  if (state.cancelled) return 'cancelled';
  if (state.runaway) return 'runaway';
  if (state.limited) return 'goal';
  if (state.halted) return 'halted';
  if (state.waiting) return 'waiting';
}
export class RecoveryPolicy {
  private counts: Record<RetryCause, number> = {
    truncated_call: 0,
    reasoning: 0,
    empty: 0,
    hook: 0,
  };
  private total = 0;
  constructor(private readonly budget: Readonly<Limits> = limits) {}
  private remaining(cause: RetryCause) {
    if (this.total >= this.budget.total) return false;
    switch (cause) {
      case 'empty':
        return this.counts.empty < this.budget.empty;
      case 'hook':
        return this.counts.hook < this.budget.followUp;
      default:
        return this.counts.reasoning + this.counts.truncated_call < this.budget.output;
    }
  }
  private retry(cause: RetryCause, content: string, customType: string): Retry | Stop {
    if (!this.remaining(cause)) return { kind: 'stop', reason: 'budget' };
    return { kind: 'retry', cause, content, customType };
  }
  next(state: RecoveryState): Decision {
    const stop = interruption(state);
    if (stop) return { kind: 'stop', reason: stop };
    const { reply } = state;
    if (reply?.role !== 'assistant') return { kind: 'stop', reason: 'no_reply' };
    const output = decideOutputLimitRecovery(
      reply,
      this.counts.truncated_call + this.counts.reasoning,
      this.budget.output,
    );
    if (output.kind === 'exhausted') return { kind: 'stop', reason: 'budget' };
    if (output.kind === 'retry')
      return this.retry(
        output.mode === 'reasoning' ? 'reasoning' : 'truncated_call',
        output.prompt,
        'nisyro-output-budget-retry',
      );
    if (emptyReply(reply))
      return this.retry('empty', EMPTY_REPLY_REMINDER, 'nisyro-empty-reply-retry');
    if (reply.stopReason !== 'stop') return { kind: 'stop', reason: 'terminal' };
    if (reply.content.some((block) => block.type === 'toolCall'))
      return { kind: 'stop', reason: 'tool_call' };
    if (!state.hooks) return { kind: 'stop', reason: 'complete' };
    return { kind: 'review', reply, active: this.counts.hook > 0 };
  }
  followUp(state: RecoveryState, content?: string): Retry | Stop {
    const stop = interruption(state);
    if (stop) return { kind: 'stop', reason: stop };
    if (!content?.trim()) return { kind: 'stop', reason: 'complete' };
    return this.retry('hook', content, 'nisyro-hook-follow-up');
  }
  consume(cause: RetryCause) {
    if (!this.remaining(cause)) throw new Error('Turn recovery budget exhausted');
    this.total++;
    this.counts[cause]++;
  }
  snapshot() {
    return {
      ...this.counts,
      total: this.total,
      remaining: Math.max(0, this.budget.total - this.total),
    };
  }
}
