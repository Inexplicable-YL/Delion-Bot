import { z } from 'zod';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import type { Live } from '../session/live';
import type { FinishedTask, StoredTask } from '../tasks/tasks';
import { taskResultFacts, taskFacts } from '../tools/execution-facts';

export const GOAL_TASKS = 'nisyro-goal-tasks';
export const GOAL_TASK_OUTCOME = 'nisyro-goal-task-outcome';
export const GOAL_RESUMED_TASKS = 'nisyro-goal-resumed-tasks';
const pendingTasks = z.array(z.tuple([z.string(), z.number()]));
export const resumedTaskFacts = z.array(taskFacts);

export function trackGoalTask(
  entry: Live,
  ...[task, state]:
    | [Pick<StoredTask, 'id' | 'startedAt'>, 'start']
    | [
        Pick<
          FinishedTask,
          'id' | 'startedAt' | 'kind' | 'status' | 'exitCode' | 'timedOut' | 'errorCode'
        >,
        'finish',
      ]
) {
  if (entry.goal?.status !== 'active') return;
  const tasks = (entry.goalTasks ??= new Map());
  if (state === 'start') tasks.set(task.id, task.startedAt);
  else {
    if (tasks.get(task.id) !== task.startedAt) return;
    entry.session.sessionManager.appendCustomEntry(
      GOAL_TASK_OUTCOME,
      taskResultFacts({ ...task, taskId: task.id }),
    );
    tasks.delete(task.id);
  }
  entry.session.sessionManager.appendCustomEntry(GOAL_TASKS, [...tasks]);
}

export function resumeTaskHistory(
  branch: readonly SessionEntry[],
  records: readonly StoredTask[],
  goalType: string,
) {
  const checkpoint = branch.findLast(
    (record) =>
      record.type === 'custom' &&
      (record.customType === GOAL_TASKS || record.customType === goalType),
  );
  const pending =
    checkpoint?.type === 'custom' && checkpoint.customType === GOAL_TASKS
      ? pendingTasks.parse(checkpoint.data)
      : [];
  const tasks = new Map(pending);
  const active = new Map<string, number>();
  const outcomes = [];
  for (const task of records) {
    if (tasks.get(task.id) !== task.startedAt) continue;
    if (task.status === 'running') active.set(task.id, task.startedAt);
    outcomes.push(taskResultFacts({ ...task, taskId: task.id }));
  }
  return { active, outcomes };
}
