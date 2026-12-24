import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { z } from 'zod';
import { normalizeTasks } from './providers';
import { systemReminderService } from './service';
import type { SystemReminderTask } from './types';

const backgroundTaskMessage = 'nisyro-background-tasks';
const storedTasks = z.object({
  tasks: z.array(
    z.object({
      id: z.string().min(1),
      kind: z.enum(['bash', 'subagent']),
      label: z.string().optional(),
    }),
  ),
});

function backgroundTaskDetails(message: AgentMessage) {
  if (message.role !== 'custom' || message.customType !== backgroundTaskMessage) return;
  const parsed = storedTasks.safeParse(message.details);
  if (!parsed.success) return;
  return { tasks: normalizeTasks(parsed.data.tasks) };
}

function sameTasks(left: readonly SystemReminderTask[], right: readonly SystemReminderTask[]) {
  return (
    left.length === right.length &&
    left.every(
      ({ id, kind, label }, index) =>
        id === right[index]?.id && kind === right[index]?.kind && label === right[index]?.label,
    )
  );
}

export function backgroundTaskReminderUpdate(
  messages: readonly AgentMessage[],
  tasks: readonly SystemReminderTask[],
) {
  const current = normalizeTasks(tasks);
  let previous: ReturnType<typeof backgroundTaskDetails>;
  let compacted = false;
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (message.role === 'compactionSummary' || message.role === 'branchSummary') {
      compacted = true;
      break;
    }
    if (message.role !== 'custom' || message.customType !== backgroundTaskMessage) continue;
    previous = backgroundTaskDetails(message);
    break;
  }
  if (previous && sameTasks(previous.tasks, current)) return;
  if (!previous && !current.length && !compacted) return;
  return {
    role: 'custom' as const,
    customType: backgroundTaskMessage,
    content: systemReminderService.build({ backgroundTasks: current }),
    display: false,
    details: { tasks: current },
    timestamp: Date.now(),
  };
}

export function backgroundTaskReminderSnapshot(message: AgentMessage) {
  const details = backgroundTaskDetails(message);
  if (!details) return;
  return {
    full: true,
    render: () => systemReminderService.build({ backgroundTasks: details.tasks }),
  };
}
