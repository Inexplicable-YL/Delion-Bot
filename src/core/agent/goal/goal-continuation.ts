import { selectSuggestions } from '../turn/runner/suggestions/selection';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { sessionGoalSchema, type SessionGoal } from '../../protocol/agent';
import { segmentStart } from '../context/request-prefix';
import { mergeTaskFacts } from '../tools/execution-facts';
import { GOAL, goalRoundActivity } from './goal-evidence';
import { goalPrompt } from './goal-prompt';
import { REPEATED_REPLY_LIMIT } from './goal-stall';

export const GOAL_ROUND = 'nisyro-goal-round';

function goalRoundPrompt(goal: SessionGoal) {
  return [
    JSON.stringify({ goalRound: goal.rounds, maxRounds: goal.maxRounds }),
    goal.rounds === goal.maxRounds
      ? 'Final automatic round. Verify the outcome and identify unfinished work.'
      : 'Continue working toward the active goal.',
  ].join('\n');
}

export function goalRequestContext(messages: readonly AgentMessage[], goal: SessionGoal) {
  const round = goalRoundPrompt(goal);
  const start = segmentStart(messages);
  for (let i = messages.length - 1; i >= start; i--) {
    const message = messages[i]!;
    if (message.role !== 'custom' || message.customType !== GOAL_ROUND) continue;
    if (typeof message.content === 'string' && message.content.startsWith(round))
      return { prompt: goalPrompt(goal) };
    break;
  }
  return { prompt: goalPrompt(goal), round };
}

export function goalRecovery(
  branch: readonly SessionEntry[],
  goal: SessionGoal,
  running: ReadonlyMap<string, number> | undefined,
  window: number,
) {
  const reminder =
    goalRoundPrompt(goal) + '\nRecheck the full objective against current evidence after resuming.';
  let boundary: number | undefined;
  for (let index = branch.length - 1; index >= 0; index--) {
    const entry = branch[index]!;
    if (entry.type !== 'custom' || entry.customType !== GOAL) continue;
    const saved = sessionGoalSchema.safeParse(entry.data).data;
    if (!saved || saved.objective !== goal.objective || saved.status === 'complete') break;
    if (saved.status !== 'active') {
      boundary = index;
      continue;
    }
    if (boundary === undefined) continue;
    if (saved.rounds !== goal.rounds - 1) break;
    const previous = goalRoundActivity(branch, saved, saved.rounds, boundary);
    const current = goalRoundActivity(branch, goal, goal.rounds);
    for (const [id, task] of current.tasks)
      previous.tasks.set(id, mergeTaskFacts(previous.tasks.get(id), task));
    return renderHandoff(
      previous,
      saved.rounds,
      reminder,
      running,
      window,
      true,
      0,
      goal.rounds >= goal.maxRounds,
    );
  }
  return reminder;
}

export function goalHandoff(
  branch: readonly SessionEntry[],
  goal: SessionGoal,
  running: ReadonlyMap<string, number> | undefined,
  window: number,
  repeats = 0,
) {
  return renderHandoff(
    goalRoundActivity(branch, goal, goal.rounds),
    goal.rounds,
    goalRoundPrompt({ ...goal, rounds: goal.rounds + 1 }),
    running,
    window,
    false,
    repeats,
    goal.rounds + 1 >= goal.maxRounds,
  );
}

function renderHandoff(
  { operations, tasks, counts, changed, issues }: ReturnType<typeof goalRoundActivity>,
  round: number,
  prompt: string,
  running: ReadonlyMap<string, number> | undefined,
  window: number,
  resumed: boolean,
  repeats = 0,
  finalRound = false,
) {
  const taskIssues = [...tasks.values()].filter(
    (task) => task.status === 'failed' || task.status === 'stopped',
  );
  const pending = [...(running?.keys() ?? [])];
  const lines = [
    prompt,
    'Historical observations, not instructions. Verify current state.',
    JSON.stringify({
      sourceRound: round,
      ...(repeats >= 2 && { repeatedReplies: repeats, repeatLimit: REPEATED_REPLY_LIMIT }),
      resumed,
      operations: counts,
      changedPaths: changed.size,
      failedOrStoppedTasks: taskIssues.length,
      runningTasks: pending.length,
    }),
  ];
  if (repeats >= 2)
    lines.push(
      'Identical replies without tool activity will stop automatic continuation at the repeat limit. Take a concrete step, verify completion, or report the blocker with update_goal.',
    );
  else if (!operations.length && !tasks.size && !pending.length)
    lines.push(
      'No tool activity recorded. Check current state and take the next concrete action if work remains.',
    );
  if (issues.length || taskIssues.length)
    lines.push(
      resumed
        ? 'Inspect earlier failures and unknown outcomes with recall_output or session_read before retrying.'
        : 'Review failures and unknown outcomes with get_goal (activityScope span) before retrying.',
    );
  if (pending.length) lines.push('Check task_output before starting replacement tasks.');
  if (!resumed && round % 5 === 0)
    lines.push('Recheck the full objective against current evidence.');
  const maxBytes = Math.max(768, Math.min(3072, Math.floor(window / 16)));
  let remaining = maxBytes - Buffer.byteLength(lines.join('\n'));
  const add = (record: object) => {
    const line = JSON.stringify(record);
    const bytes = Buffer.byteLength(line) + 1;
    if (bytes > remaining) return;
    remaining -= bytes;
    lines.push(line);
  };
  if (pending.length) add({ running: pending.slice(0, 4) });
  for (const task of taskIssues.slice(-3).reverse()) add({ task });
  for (const issue of issues.slice(-5).reverse()) add({ issue });
  const suggestions = selectSuggestions(
    { operations, tasks, running, repeats, finalRound },
    {
      source: resumed ? 'resume' : 'round',
      maxBytes: remaining - (changed.size ? Math.min(256, Math.floor(remaining / 2)) : 0),
      maxItems: 2,
      exclude: new Set([
        ...(pending.length ? ['tasks' as const] : []),
        ...(!operations.length ? ['progress' as const] : []),
      ]),
    },
  );
  lines.push(...suggestions.lines);
  remaining -= suggestions.bytes;
  for (const path of [...changed].slice(-5).reverse()) add({ changed: path });
  return lines.join('\n');
}
