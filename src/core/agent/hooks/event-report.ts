import { channel } from 'node:diagnostics_channel';
import type { AuditEntry } from '../../protocol/hook-audit';
import type { Handler, HookDecision, HookInput } from './events';
import type { MatchEvidence } from './matching';

const evaluations = channel('nisyro.hook.evaluation');

type Skipped = 'cancelled' | 'stopped';

export class EventReport {
  private matched = 0;
  private skippedCount = 0;
  private errors = 0;
  private elapsed = 0;
  private rewrites = 0;
  private outputBytes = 0;
  private inputBytes = 0;
  private blockedBy?: string;

  constructor(
    private readonly input: HookInput,
    private readonly eventId: string,
    private readonly candidates: number,
  ) {}

  private publish(rule: Handler, reason: Skipped | 'unmatched', match?: MatchEvidence) {
    if (!evaluations.hasSubscribers) return;
    evaluations.publish({
      sessionId: this.input.session_id,
      turnId: this.input.turn_id,
      toolUseId: this.input.tool_use_id,
      eventId: this.eventId,
      event: this.input.hook_event_name,
      ruleId: rule.id,
      source: 'origin' in rule ? rule.origin : 'settings',
      reason,
      match: match?.reason,
      commands: match?.command?.commands,
      ambiguous: match?.command?.ambiguous,
      blockedBy: this.blockedBy,
    });
  }

  unmatched(rule: Handler, match: MatchEvidence) {
    this.publish(rule, 'unmatched', match);
  }

  skipped(rule: Handler, reason: Skipped) {
    this.skippedCount++;
    this.publish(rule, reason);
  }

  completed(run: AuditEntry) {
    this.matched++;
    this.elapsed += run.duration;
    const trace = run.trace;
    if (!trace) return;
    this.inputBytes += trace.inputBytes ?? 0;
    this.outputBytes += (trace.stdoutBytes ?? 0) + (trace.stderrBytes ?? 0);
    if (trace.effects.includes('block') || trace.effects.includes('halt'))
      this.blockedBy ??= run.ruleId;
    if (trace.effects.includes('input') || trace.effects.includes('result')) this.rewrites++;
    if (trace.cause) this.errors++;
  }

  finish(decision: HookDecision) {
    return {
      candidates: this.candidates,
      executed: this.matched,
      unmatched: this.candidates - this.matched - this.skippedCount,
      skipped: this.skippedCount,
      errors: this.errors,
      blockedBy: this.blockedBy,
      toolUseId: this.input.tool_use_id,
      parentToolUseId: this.input.parent_tool_use_id,
      executionMs: this.elapsed,
      rewrites: this.rewrites,
      inputBytes: this.inputBytes,
      outputBytes: this.outputBytes,
      changedInput: !!decision.input,
      changedResult: decision.result !== undefined,
      requestedApproval: !!decision.ask,
      deferred: !!decision.defer,
    };
  }
}
