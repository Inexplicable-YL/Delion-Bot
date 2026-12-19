import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { sessionGoalSchema, type SessionGoal } from '../../protocol/agent';
import { TASK_NOTICE } from '../tools/execution-facts';
import { GOAL } from './goal-evidence';
import { GOAL_RESUMED_TASKS, GOAL_TASK_OUTCOME, GOAL_TASKS } from './goal-tasks';

export const REPEATED_REPLY_LIMIT = 5;

export function repeatedGoalReplies(branch: readonly SessionEntry[], goal: SessionGoal) {
  let count = 0;
  let initialInput = false;
  let previous: string | undefined;
  let reply: string | undefined;
  for (let i = branch.length - 1; i >= 0 && count < REPEATED_REPLY_LIMIT; i--) {
    const entry = branch[i]!;
    if (entry.type === 'context_edit' || entry.type === 'branch_summary') break;
    if (entry.type === 'custom_message' && entry.customType === TASK_NOTICE) break;
    if (entry.type === 'message') {
      const message = entry.message;
      if (goal.rounds - count === 1 && reply) {
        if (message.role === 'system' && initialInput) continue;
        if (message.role === 'user' && !initialInput) {
          initialInput = true;
          continue;
        }
      }
      if (message.role !== 'assistant' || reply || message.stopReason !== 'stop') break;
      if (message.content.some((block) => block.type === 'toolCall')) break;
      reply = message.content
        .flatMap((block) => (block.type === 'text' ? [block.text] : []))
        .join('')
        .trim();
      if (!reply || (previous !== undefined && previous !== reply)) break;
    }
    if (entry.type !== 'custom') continue;
    if (
      entry.customType === GOAL_TASKS ||
      entry.customType === GOAL_RESUMED_TASKS ||
      entry.customType === GOAL_TASK_OUTCOME
    )
      break;
    if (entry.customType !== GOAL) continue;
    const saved = sessionGoalSchema.safeParse(entry.data).data;
    if (
      !reply ||
      saved?.status !== 'active' ||
      saved.objective !== goal.objective ||
      saved.rounds !== goal.rounds - count
    )
      break;
    previous = reply;
    reply = undefined;
    count++;
    if (saved.rounds === 1) break;
  }
  return count;
}
