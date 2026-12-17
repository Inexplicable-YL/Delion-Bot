import { z } from 'zod';
import { taskNoticeDetailsSchema, taskStatusSchema } from '../../protocol/agent';

export const TASK_NOTICE = 'delion-task';

const commandFacts = z.object({
  exitCode: z.number().int().optional(),
  timedOut: z.literal(true).optional(),
  taskId: z.string().optional(),
});
const taskFacts = taskNoticeDetailsSchema
  .pick({ taskId: true, kind: true, exitCode: true })
  .extend({
    status: taskStatusSchema.or(z.literal('stopping')),
  });
export type TaskFacts = z.infer<typeof taskFacts>;
export type CommandFacts = z.infer<typeof commandFacts>;

const subagentFacts = taskFacts.pick({ taskId: true, status: true });
const executionFacts = z.object({
  command: commandFacts.optional(),
  task: taskFacts.optional(),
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
  if (name === 'command' && facts?.command) return { command: facts.command };
  if ((name === 'task_output' || name === 'task_list') && facts?.task) return { task: facts.task };
}

export function programFacts(details: unknown) {
  return nestedFacts.safeParse(details).data?.executionFacts;
}
