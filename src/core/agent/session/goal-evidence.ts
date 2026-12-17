import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import {
  TASK_NOTICE,
  toolFacts,
  programFacts,
  type CommandFacts,
  type TaskFacts,
} from '../execution-facts';
import { taskNoticeDetailsSchema, sessionGoalSchema, type SessionGoal } from '../../protocol/agent';
import { hasResultHistory, resultRef } from './result-history';
import { excerpt } from './checkpoint';

export const GOAL = 'delion-goal';

const fileTools = new Set(['edit', 'write', 'read', 'delete', 'mkdir']);
const controls = new Set(['get_goal', 'update_goal']);

type Operation = {
  name: string;
  outcome: 'ok' | 'error' | 'unfinished';
  path?: string;
  nested?: true;
  command?: CommandFacts;
  outputRef?: string;
  programRef?: string;
};

export function goalEvidence(branch: readonly SessionEntry[], goal: SessionGoal) {
  let start = branch.length;
  let messages = 0;
  let partial = false;
  for (let i = branch.length - 1; i >= 0; i--) {
    const entry = branch[i]!;
    if (entry.type === 'custom' && entry.customType === GOAL) {
      const previous = sessionGoalSchema.safeParse(entry.data);
      if (!previous.success || previous.data.objective !== goal.objective) break;
      if (previous.data.status !== 'active') {
        partial = true;
        break;
      }
      start = i;
      if (previous.data.rounds === 1) break;
    }
    if (
      (entry.type === 'message' ||
        (entry.type === 'custom_message' && entry.customType === TASK_NOTICE)) &&
      ++messages > 200
    ) {
      partial = true;
      start = i + 1;
      break;
    }
  }
  const tasks = new Map<string, TaskFacts>();
  const observeTask = (task: TaskFacts) => {
    tasks.delete(task.taskId);
    tasks.set(task.taskId, task);
  };
  const pending = new Map<string, Operation>();
  const operations: Operation[] = [];
  for (let index = start; index < branch.length; index++) {
    const entry = branch[index]!;
    if (entry.type === 'custom_message' && entry.customType === TASK_NOTICE) {
      const notice = taskNoticeDetailsSchema.safeParse(entry.details).data;
      if (notice)
        observeTask({
          taskId: notice.taskId,
          kind: notice.kind,
          status: notice.status,
          ...(notice.exitCode != null && { exitCode: notice.exitCode }),
        });
      continue;
    }
    if (entry.type !== 'message') continue;
    const message = entry.message;
    if (message.role === 'assistant') {
      for (const call of message.content) {
        if (call.type !== 'toolCall' || controls.has(call.name)) continue;
        const path = call.arguments.path;
        const operation: Operation = {
          name: call.name,
          outcome: 'unfinished',
          ...(fileTools.has(call.name) && typeof path === 'string' && { path: excerpt(path, 256) }),
        };
        operations.push(operation);
        pending.set(call.id, operation);
      }
    } else if (message.role === 'toolResult' && !controls.has(message.toolName)) {
      const matching = pending.get(message.toolCallId);
      const operation: Operation =
        matching?.name === message.toolName
          ? matching
          : { name: message.toolName, outcome: 'unfinished' };
      if (operation !== matching) operations.push(operation);
      pending.delete(message.toolCallId);
      operation.outcome = message.isError ? 'error' : 'ok';
      if (hasResultHistory(message.toolName)) operation.outputRef = resultRef(message);
      const facts = toolFacts(message.toolName, message.details);
      if (facts?.command) operation.command = facts.command;
      if (facts?.task) observeTask(facts.task);
      const nested = message.toolName === 'run_code' ? programFacts(message.details) : undefined;
      for (const call of message.nestedCalls?.calls ?? []) {
        const observation = nested?.[call.id];
        if (call.name === 'task_output' && observation?.task) observeTask(observation.task);
        const path = call.arguments?.path;
        operations.push({
          name: call.name,
          outcome: call.status,
          nested: true,
          ...(operation.outputRef && { programRef: operation.outputRef }),
          ...(call.name === 'command' && observation?.command && { command: observation.command }),
          ...(fileTools.has(call.name) && typeof path === 'string' && { path: excerpt(path, 256) }),
        });
      }
    }
  }
  const counts = { ok: 0, error: 0, unfinished: 0 };
  for (const operation of operations) counts[operation.outcome]++;
  const observed = [...tasks.values()];
  const taskIssues = observed.filter(
    (task) => task.status === 'failed' || task.status === 'stopped',
  );
  const issues = operations.filter((operation) => operation.outcome !== 'ok');
  return {
    partial: partial || operations.length > 24 || tasks.size > 12,
    counts,
    recent: operations.slice(-24),
    ...(issues.length && { recentIssues: issues.slice(-8) }),
    ...(tasks.size && {
      observedTasks: {
        total: tasks.size,
        failedOrStopped: taskIssues.length,
        recent: observed.slice(-12),
        recentIssues: taskIssues.slice(-8),
      },
    }),
  };
}
