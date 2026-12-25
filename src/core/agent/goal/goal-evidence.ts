import { incompleteProgram } from '../context/program-history';
import { GOAL_RESUMED_TASKS, GOAL_TASK_OUTCOME, resumedTaskFacts } from './goal-tasks';
import { createHash } from 'node:crypto';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import {
  TASK_NOTICE,
  noticeFacts,
  mergeTaskFacts,
  taskFacts,
  toolFacts,
  programFacts,
  type CommandFacts,
  type TaskFacts,
} from '../tools/execution-facts';
import { sessionGoalSchema, type SessionGoal } from '../../protocol/agent';
import { hasResultHistory, resultRef } from '../context/result-history';
import { isMissingToolResult } from '../session/repair';
import { excerpt } from '../context/checkpoint';

export const GOAL = 'nisyro-goal';

const fileTools = new Set(['edit', 'write', 'read', 'delete', 'mkdir']);
const controls = new Set(['get_goal', 'update_goal', 'todo_write', 'todo_read']);

type Operation = {
  name: string;
  outcome: 'ok' | 'error' | 'unfinished';
  path?: string;
  nested?: true;
  command?: CommandFacts;
  outputRef?: string;
  programRef?: string;
  callsComplete?: false;
  callCount?: number;
  callOffset?: number;
};

class ActivityPage {
  private remaining: number;

  constructor(byteLimit: number) {
    this.remaining = byteLimit;
  }

  private take(value: unknown, required = false) {
    const cost = Buffer.byteLength(JSON.stringify(value)) + 1;
    if (!required && cost > this.remaining) return false;
    this.remaining -= cost;
    return true;
  }

  select(
    operations: readonly Operation[],
    before: number,
    operationLimit: number,
    tasks: readonly TaskFacts[],
    tasksBefore: number,
    taskLimit: number,
  ) {
    let first = before;
    let firstTask = tasksBefore;
    let includeOperations = true;
    let includeTasks = true;
    while (includeOperations || includeTasks) {
      includeOperations =
        first > 0 &&
        before - first < operationLimit &&
        this.take(operations[first - 1], first === before);
      if (includeOperations) first--;
      includeTasks =
        firstTask > 0 &&
        tasksBefore - firstTask < taskLimit &&
        this.take(tasks[firstTask - 1], firstTask === tasksBefore && first === before);
      if (includeTasks) firstTask--;
    }
    return { first, firstTask };
  }

  tail<T>(items: readonly T[], limit: number) {
    let start = items.length;
    while (start > 0 && items.length - start < limit && this.take(items[start - 1])) start--;
    return items.slice(start);
  }
}

export type GoalIssueCursor = { marker: string; before: number; tasksBefore: number };

function issuePageMarker(reviewRef: string, before: number, tasksBefore: number) {
  return createHash('sha256')
    .update(JSON.stringify([reviewRef, before, tasksBefore]))
    .digest('hex')
    .slice(0, 20);
}

export function goalEvidence(
  branch: readonly SessionEntry[],
  goal: SessionGoal,
  scope: 'recent' | 'span' = 'recent',
  cursor?: GoalIssueCursor,
  byteLimit = 12_288,
) {
  let start = branch.length;
  let messages = 0;
  let countsPartial = false;
  let resumed = false;
  for (let i = branch.length - 1; i >= 0; i--) {
    const entry = branch[i]!;
    if (entry.type === 'custom' && entry.customType === GOAL) {
      const previous = sessionGoalSchema.safeParse(entry.data);
      if (!previous.success || previous.data.objective !== goal.objective) break;
      if (previous.data.status !== 'active') {
        resumed = true;
        break;
      }
      start = i;
      if (previous.data.rounds === 1) break;
    }
    if (
      scope === 'recent' &&
      (entry.type === 'message' ||
        (entry.type === 'custom_message' && entry.customType === TASK_NOTICE)) &&
      ++messages > 200
    ) {
      countsPartial = true;
      start = i + 1;
      break;
    }
  }
  const { operations, tasks } = collectOperations(branch, start, branch.length);
  const counts = { ok: 0, error: 0, unfinished: 0 };
  for (const operation of operations) counts[operation.outcome]++;
  const observed = [...tasks.values()];
  const taskIssues = observed.filter(
    (task) => task.status === 'failed' || task.status === 'stopped',
  );
  const issues = operations.filter((operation) => operation.outcome !== 'ok');
  const reviewRef =
    scope === 'span' && (issues.length || taskIssues.length)
      ? createHash('sha256')
          .update(JSON.stringify([branch[start]?.id, goal.objective, issues, taskIssues]))
          .digest('hex')
          .slice(0, 20)
      : undefined;
  if (
    cursor &&
    (!reviewRef ||
      cursor.marker !== issuePageMarker(reviewRef, cursor.before, cursor.tasksBefore) ||
      cursor.before > issues.length ||
      cursor.tasksBefore > taskIssues.length)
  )
    throw new Error(
      'The issue review changed. Restart with activityScope span and no issueCursor.',
    );
  const before = cursor?.before ?? issues.length;
  const tasksBefore = cursor?.tasksBefore ?? taskIssues.length;
  const page = new ActivityPage(byteLimit);
  const { first, firstTask } = page.select(issues, before, 8, taskIssues, tasksBefore, 8);
  const recentTasks = page.tail(observed, 12);
  const recent = page.tail(operations, 24);
  const moreIssues = first > 0 || firstTask > 0;
  return {
    ...(reviewRef && { reviewRef }),
    ...(reviewRef &&
      moreIssues && {
        nextIssues: {
          marker: issuePageMarker(reviewRef, first, firstTask),
          before: first,
          tasksBefore: firstTask,
        },
      }),
    scope,
    countsPartial,
    partial:
      resumed ||
      countsPartial ||
      operations.length > recent.length ||
      tasks.size > recentTasks.length ||
      moreIssues ||
      cursor !== undefined,
    counts,
    recent,
    ...(issues.length && { recentIssues: issues.slice(first, before) }),
    ...(tasks.size && {
      observedTasks: {
        total: tasks.size,
        failedOrStopped: taskIssues.length,
        recent: recentTasks,
        recentIssues: taskIssues.slice(firstTask, tasksBefore),
      },
    }),
  };
}

function collectOperations(branch: readonly SessionEntry[], start: number, end: number) {
  const tasks = new Map<string, TaskFacts>();
  const observeTask = (task: TaskFacts) => {
    const previous = tasks.get(task.taskId);
    const next = mergeTaskFacts(previous, task);
    if (next === previous) return;
    tasks.delete(task.taskId);
    tasks.set(task.taskId, next);
  };
  const refreshTasks = (page: TaskFacts[]) => {
    for (const task of page) if (tasks.has(task.taskId)) observeTask(task);
  };
  const batch = new Map<string, Operation>();
  const recorded = new Set<string>();
  const operations: Operation[] = [];
  for (let index = start; index < end; index++) {
    const entry = branch[index]!;
    if (entry.type === 'custom' && entry.customType === GOAL_TASK_OUTCOME) {
      observeTask(taskFacts.parse(entry.data));
      continue;
    }
    if (entry.type === 'custom' && entry.customType === GOAL_RESUMED_TASKS) {
      for (const task of resumedTaskFacts.parse(entry.data)) observeTask(task);
      continue;
    }
    if (entry.type === 'custom_message' && entry.customType === TASK_NOTICE) {
      const notice = noticeFacts(entry.details);
      if (notice) observeTask(notice);
      continue;
    }
    if (
      entry.type === 'compaction' ||
      entry.type === 'context_edit' ||
      entry.type === 'branch_summary'
    ) {
      batch.clear();
      recorded.clear();
    }
    if (entry.type !== 'message') continue;
    const message = entry.message;
    if (message.role === 'assistant' || message.role === 'user') {
      batch.clear();
      recorded.clear();
    }
    if (message.role === 'assistant') {
      if (message.stopReason === 'aborted' || message.stopReason === 'error') continue;
      for (const call of message.content) {
        if (
          call.type !== 'toolCall' ||
          !call.id ||
          !call.name ||
          controls.has(call.name) ||
          batch.has(call.id)
        )
          continue;
        const path = call.arguments.path;
        const operation: Operation = {
          name: call.name,
          outcome: 'unfinished',
          ...(fileTools.has(call.name) && typeof path === 'string' && { path: excerpt(path, 256) }),
        };
        operations.push(operation);
        batch.set(call.id, operation);
      }
    } else if (message.role === 'toolResult' && !controls.has(message.toolName)) {
      const matching = batch.get(message.toolCallId);
      if (recorded.has(message.toolCallId) || (matching && matching.name !== message.toolName))
        continue;
      const operation: Operation = matching ?? { name: message.toolName, outcome: 'unfinished' };
      if (!matching) operations.push(operation);
      recorded.add(message.toolCallId);
      if (isMissingToolResult(message)) continue;
      operation.outcome = message.isError ? 'error' : 'ok';
      if (incompleteProgram(message)) {
        operation.callsComplete = false;
        operation.callCount = message.nestedCalls!.calls.length;
        if (!message.isError) operation.outcome = 'unfinished';
      }
      if (hasResultHistory(message.toolName)) operation.outputRef = resultRef(message);
      const facts = toolFacts(message.toolName, message.details);
      if (facts?.command) operation.command = facts.command;
      if (facts?.task) observeTask(facts.task);
      if (facts?.taskPage) refreshTasks(facts.taskPage);
      const nested = message.toolName === 'run_code' ? programFacts(message.details) : undefined;
      for (const [callOffset, call] of (message.nestedCalls?.calls ?? []).entries()) {
        if (controls.has(call.name)) continue;
        const observation = nested?.[call.id];
        if (call.name === 'task_list' && observation?.taskPage) refreshTasks(observation.taskPage);
        if (
          (call.name === 'task_output' || call.name === 'task_list' || call.name === 'task') &&
          observation?.task
        )
          observeTask(observation.task);
        const path = call.arguments?.path;
        operations.push({
          name: call.name,
          outcome: call.status,
          nested: true,
          ...(operation.outputRef && { programRef: operation.outputRef, callOffset }),
          ...(call.name === 'command' && observation?.command && { command: observation.command }),
          ...(fileTools.has(call.name) && typeof path === 'string' && { path: excerpt(path, 256) }),
        });
      }
    }
  }

  for (const operation of operations) {
    const command = operation.command;
    if (command?.timedOut || (command?.exitCode != null && command.exitCode !== 0))
      operation.outcome = 'error';
  }
  return { operations, tasks };
}

export type GoalHistoryCursor = { marker: string; before: number; tasksBefore: number };

export function goalRoundActivity(
  branch: readonly SessionEntry[],
  goal: SessionGoal,
  round: number,
  end = branch.length,
) {
  let start = -1;
  let previousRound: number | undefined;
  for (let index = end - 1; index >= 0; index--) {
    const entry = branch[index]!;
    if (entry.type !== 'custom' || entry.customType !== GOAL) continue;
    const saved = sessionGoalSchema.safeParse(entry.data).data;
    if (!saved || saved.objective !== goal.objective || saved.status !== 'active') break;
    if (saved.rounds < round) {
      previousRound = saved.rounds;
      break;
    }
    if (saved.rounds === round) start = index;
    else end = index;
    if (saved.rounds === 1) break;
  }
  if (start < 0)
    throw new Error(
      'That round does not belong to the active goal span. Check the current round, edits and resumes.',
    );
  const { operations, tasks } = collectOperations(branch, start, end);
  const counts = { ok: 0, error: 0, unfinished: 0 };
  const changed = new Set<string>();
  const issues = [];
  for (const operation of operations) {
    counts[operation.outcome]++;
    if (operation.outcome !== 'ok') issues.push(operation);
    else if (operation.path && operation.name !== 'read') {
      changed.delete(operation.path);
      changed.add(operation.path);
    }
  }
  return { operations, tasks, counts, changed, issues, previousRound, markerId: branch[start]!.id };
}

export function goalRoundHistory(
  branch: readonly SessionEntry[],
  goal: SessionGoal,
  round: number,
  cursor?: GoalHistoryCursor,
  byteLimit = 12_288,
) {
  const {
    operations,
    tasks,
    counts,
    changed: changes,
    previousRound,
    markerId,
  } = goalRoundActivity(branch, goal, round);
  const before = cursor?.before ?? operations.length;
  const taskList = [...tasks.values()];
  const tasksBefore = cursor?.tasksBefore ?? taskList.length;
  const marker = createHash('sha256')
    .update(JSON.stringify([markerId, round, taskList]))
    .digest('hex')
    .slice(0, 20);
  if (
    (cursor && cursor.marker !== marker) ||
    before > operations.length ||
    tasksBefore > taskList.length
  )
    throw new Error('The round history changed. Restart without the cursor.');
  const page = new ActivityPage(byteLimit);
  const { first, firstTask } = page.select(operations, before, 24, taskList, tasksBefore, 12);
  const changedPaths = page.tail([...changes], 12);
  const taskCounts = { completed: 0, failed: 0, stopped: 0, running: 0, stopping: 0 };
  for (const task of tasks.values()) taskCounts[task.status]++;
  return {
    round,
    counts,
    taskCounts,
    tasks: taskList.slice(firstTask, tasksBefore),
    operations: operations.slice(first, before),
    firstOperation: first,
    totalOperations: operations.length,
    changedPaths,
    changedPathsPartial: changes.size > changedPaths.length,
    ...((first > 0 || firstTask > 0) && {
      next: { marker, before: first, tasksBefore: firstTask },
    }),
    ...(previousRound !== undefined && { previousRound }),
  };
}
