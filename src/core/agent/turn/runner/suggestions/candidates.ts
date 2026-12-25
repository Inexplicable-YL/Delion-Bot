import type { Activity, Observations } from './activity';
export type Concern =
  'effects' | 'failure' | 'tasks' | 'validation' | 'progress' | 'scope' | 'clarification';
export interface Suggestion {
  reason: string;
  concern: Concern;
  priority: number;
  count: number;
  text: string;
  source?: number;
}
export function suggestionsFor(input: Activity, evidence: Observations) {
  const suggestions: Suggestion[] = [];
  function add(
    reason: string,
    concern: Concern,
    priority: number,
    count: number,
    text: string,
    source?: number,
  ) {
    if (count > 0) suggestions.push({ reason, concern, priority, count, text, source });
  }
  const { operations, finalRound, repeats = 0 } = input;
  const f = evidence;
  const lastUnknown = f.unknown.at(-1);
  const lastFailure = f.failures.at(-1);
  if (f.unfinishedQuestion)
    add(
      'unanswered',
      'clarification',
      100,
      1,
      'Check for a user answer before making the dependent decision.',
    );
  if (f.uncertainPrograms)
    add(
      'partial_program',
      'effects',
      99,
      f.uncertainPrograms,
      'Reconcile completed program calls and missing results before rerunning any side effects.',
      operations.findLastIndex((o) => o.callsComplete === false),
    );
  if (f.uncertainEffects)
    add(
      'unconfirmed_effect',
      'effects',
      97,
      f.uncertainEffects,
      'Inspect the current state of unfinished operations before deciding whether a retry is safe.',
      lastUnknown,
    );
  if (f.lastTimeout >= 0 && f.lastTimeout >= f.lastExit)
    add(
      'timed_out',
      'effects',
      98,
      1,
      'Check for partial changes and a still-running process before replacing the timed-out command.',
      f.lastTimeout,
    );
  if (f.stopping.size)
    add(
      'stopping',
      'tasks',
      95,
      f.stopping.size,
      'Confirm task shutdown before starting replacement work.',
    );
  if (f.unknownTasks.size)
    add(
      'task_status',
      'tasks',
      94,
      f.unknownTasks.size,
      'Resolve missing background task outcomes before scheduling the same work again.',
    );
  if (f.active.size)
    add(
      'running',
      'tasks',
      93,
      f.active.size,
      'Inspect ongoing task progress and reuse available results.',
    );
  if (f.taskErrors.size)
    add(
      'task_failure',
      'tasks',
      90,
      f.taskErrors.size,
      'Check failed task output and any partial changes it left behind.',
    );
  if (f.longestFailure >= 3 && lastFailure === operations.length - 1)
    add(
      'failure_streak',
      'failure',
      96,
      f.longestFailure,
      'Review the repeated failure and test a different approach before continuing.',
      lastFailure,
    );
  if (f.nestedFailures)
    add(
      'nested_failure',
      'failure',
      91,
      f.nestedFailures,
      'Inspect failed child calls separately from the enclosing program result.',
      operations.findLastIndex((o) => o.nested && o.outcome === 'error'),
    );
  if (f.lastFailed > f.lastExit)
    add(
      'failed_command',
      'failure',
      89,
      1,
      'Use the command exit status and saved output to isolate the failing step.',
      f.lastFailed,
    );
  if (f.failingPaths.size)
    add(
      'path_failure',
      'failure',
      87,
      f.failingPaths.size,
      'Check whether the affected paths still exist and whether earlier edits changed the expected content.',
      lastFailure,
    );
  if (f.failures.length)
    add(
      'operation_failure',
      'failure',
      80,
      f.failures.length,
      'Confirm which earlier failures still affect the remaining work.',
      lastFailure,
    );
  if (f.edits && f.lastEdit > f.lastExit) {
    if (f.lastCommand > f.lastEdit)
      add(
        'unknown_check',
        'validation',
        85,
        f.edits,
        'Confirm the outcome of checks run after the latest file changes.',
        f.lastCommand,
      );
    else
      add(
        'changes_since_check',
        'validation',
        85,
        f.edits,
        'Verify the latest changes with a targeted check before reporting completion.',
        f.lastEdit,
      );
  }
  if (f.unconfirmed.size)
    add(
      'uninspected_change',
      'validation',
      72,
      f.unconfirmed.size,
      'Compare the affected files against the requested result.',
      f.lastEdit,
    );
  if (f.uncertainReads)
    add(
      'missing_read',
      'scope',
      55,
      f.uncertainReads,
      'Recover the missing source evidence if the next decision still depends on it.',
      lastUnknown,
    );
  if (input.partialHistory)
    add(
      'partial_history',
      'scope',
      70,
      1,
      'Check prior turns for missing decisions before relying on this partial history.',
    );
  if (repeats >= 2)
    add(
      'repeated_answer',
      'progress',
      92,
      repeats,
      'Choose one remaining acceptance criterion and obtain fresh evidence for it.',
    );
  if (f.consecutiveInspections >= 6 && f.repeatedInspection >= 2)
    add(
      'repeated_inspection',
      'progress',
      76,
      f.repeatedInspection,
      'Use the evidence already gathered to resolve a concrete open question.',
    );
  if (!operations.length && !f.active.size && !f.stopping.size)
    add(
      'no_execution',
      'progress',
      45,
      1,
      'Check the current deliverable against the objective before selecting the next step.',
    );
  if (finalRound)
    add(
      'final_review',
      'scope',
      94,
      1,
      'Separate verified results from unresolved requirements in the final report.',
    );
  return suggestions;
}
