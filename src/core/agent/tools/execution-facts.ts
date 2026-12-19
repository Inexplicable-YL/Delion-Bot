import { z } from 'zod';
import { taskNoticeDetailsSchema, taskStatusSchema } from '../../protocol/agent';

export const TASK_NOTICE = 'delion-task';

const commandFacts = z.object({
  exitCode: z.number().int().optional(),
  timedOut: z.literal(true).optional(),
  taskId: z.string().optional(),
});
export const taskFacts = taskNoticeDetailsSchema
  .pick({ taskId: true, kind: true, exitCode: true })
  .extend({
    status: taskStatusSchema.or(z.literal('stopping')),
    timedOut: z.literal(true).optional(),
    errorCode: z
      .string()
      .regex(/^[A-Z][A-Z0-9_]{0,79}$/)
      .optional()
      .catch(undefined),
  });
export type TaskFacts = z.infer<typeof taskFacts>;
export function taskResultFacts(task: {
  taskId: string;
  kind: TaskFacts['kind'];
  status: TaskFacts['status'];
  exitCode?: number | null;
  timedOut?: boolean;
  errorCode?: string;
}): TaskFacts {
  return {
    taskId: task.taskId,
    kind: task.kind,
    status: task.status,
    ...(task.exitCode != null && { exitCode: task.exitCode }),
    ...(task.timedOut && { timedOut: true }),
    ...(task.errorCode && { errorCode: task.errorCode }),
  };
}

export type CommandFacts = z.infer<typeof commandFacts>;

const subagentFacts = taskFacts.pick({ taskId: true, status: true });
const executionFacts = z.object({
  command: commandFacts.optional(),
  task: taskFacts.optional(),
  taskPage: z.array(taskFacts).max(100).optional(),
});
export type ExecutionFacts = z.infer<typeof executionFacts>;
const nestedFacts = z.object({ executionFacts: z.record(z.string(), executionFacts) });

export function toolFacts(name: string, details: unknown): ExecutionFacts | undefined {
  if (name === 'task') {
    const subagent = subagentFacts.safeParse(details).data;
    if (subagent) return { task: { ...subagent, kind: 'subagent' } };
    return;
  }
  if (name !== 'command' && name !== 'task_output' && name !== 'task_list') return;
  const facts = executionFacts.safeParse(details).data;
  if (name === 'task_list' && facts?.taskPage) return { taskPage: facts.taskPage };
  if (name === 'command' && facts?.command) return { command: facts.command };
  if ((name === 'task_output' || name === 'task_list') && facts?.task) return { task: facts.task };
}

export function programFacts(details: unknown) {
  return nestedFacts.safeParse(details).data?.executionFacts;
}

export function noticeFacts(details: unknown) {
  const notice = taskNoticeDetailsSchema.safeParse(details).data;
  if (notice) return taskResultFacts(notice);
}

export function mergeTaskFacts(previous: TaskFacts | undefined, task: TaskFacts): TaskFacts {
  if (!previous || previous.kind !== task.kind) return task;
  if (previous.status === 'stopping' && task.status === 'running') return previous;
  if (previous.status !== 'running' && previous.status !== 'stopping') {
    if (task.status === 'running' || task.status === 'stopping') return previous;
  }
  if (task.status !== previous.status) return task;
  const next = {
    ...previous,
    ...(task.exitCode != null && { exitCode: task.exitCode }),
    ...(task.timedOut && { timedOut: true as const }),
    ...(task.errorCode && { errorCode: task.errorCode }),
  };
  if (
    next.errorCode === previous.errorCode &&
    next.timedOut === previous.timedOut &&
    next.exitCode === previous.exitCode
  )
    return previous;
  return next;
}

export function failedExecution(facts?: ExecutionFacts) {
  return (
    facts?.command?.timedOut ||
    Boolean(facts?.command?.exitCode) ||
    facts?.task?.status === 'failed' ||
    facts?.task?.status === 'stopped'
  );
}

export type ExecutionIssue =
  | 'tool_error'
  | 'timed_out'
  | 'nonzero_exit'
  | 'task_failed'
  | 'task_stopped'
  | 'unfinished_call'
  | 'incomplete_program';

export function executionIssue(name: string, facts?: ExecutionFacts): ExecutionIssue | undefined {
  if (!failedExecution(facts)) return;
  if (name === 'command' && facts?.command) {
    if (facts.command.timedOut) return 'timed_out';
    if (facts.command.exitCode) return 'nonzero_exit';
  }
  if (name === 'task_output' || name === 'task_list' || name === 'task') {
    if (facts?.task?.status === 'failed') return 'task_failed';
    if (facts?.task?.status === 'stopped') return 'task_stopped';
  }
}
