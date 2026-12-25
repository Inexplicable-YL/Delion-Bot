import type { DeliveryEvidence } from './delivery';
import type { PhaseClock } from './phase-clock';
import type { CompactionScheduler } from '../compaction/scheduler';
type Status = 'completed' | 'waiting_input' | 'failed' | 'stopped';
type Impact = 'incomplete' | 'degraded' | 'observed';
interface Finding {
  code: string;
  impact: Impact;
  count: number;
}
export function assessTurn(
  status: Status,
  delivery: ReturnType<DeliveryEvidence['finish']>,
  time: ReturnType<PhaseClock['finish']>,
  compaction?: ReturnType<CompactionScheduler['snapshot']>,
) {
  const findings: Finding[] = [];
  const add = (code: string, impact: Impact, count: number) => {
    if (count > 0) findings.push({ code, impact, count });
  };
  const { actions, response, issues } = delivery;
  const settled = status === 'completed' || status === 'waiting_input';
  if (status === 'completed') {
    if (
      response.last === 'empty' ||
      response.last === 'reasoning_only' ||
      response.last === 'missing'
    )
      add('no_visible_answer', 'incomplete', 1);
    if (response.last === 'partial') add('truncated_answer', 'incomplete', 1);
    if (response.last === 'interrupted') add('interrupted_answer', 'incomplete', 1);
    if (response.last === 'tool_only') add('ended_after_tool', 'observed', 1);
  }
  if (settled) {
    add('undelivered_calls', 'incomplete', actions.active + actions.waiting);
    add('missing_events', 'degraded', time.unmatched + time.openRequests);
  }
  add('malformed_arguments', 'degraded', actions.invalidArguments);
  add(
    'duplicate_calls',
    'degraded',
    issues.duplicateRequests + issues.duplicateStarts + issues.duplicateEnds,
  );
  add(
    'unmatched_calls',
    'observed',
    issues.untrackedResults + issues.untrackedStarts + issues.misordered,
  );
  add('discarded_tracking', 'observed', issues.dropped);
  if (actions.maxConsecutiveFailures >= 3)
    add('repeated_failures', 'degraded', actions.maxConsecutiveFailures);
  add('recovered_answers', 'observed', response.recovered);
  add('clock_regression', 'observed', time.invalidTimes);
  const attempts = compaction?.attempts ?? [];
  add(
    'compression_failed',
    'degraded',
    attempts.filter((item) => item.outcome === 'failed').length,
  );
  add('compression_fallback', 'observed', attempts.filter((item) => item.fallback).length);
  add(
    'compression_growth',
    'observed',
    attempts.filter((item) => item.releasedTokens !== undefined && item.releasedTokens < 0).length,
  );
  const outcome = !settled
    ? status
    : findings.some((f) => f.impact === 'incomplete')
      ? 'incomplete'
      : findings.some((f) => f.impact === 'degraded')
        ? 'degraded'
        : status === 'waiting_input'
          ? 'waiting_input'
          : 'delivered';
  return { outcome, findings, delivery, time, compaction };
}
