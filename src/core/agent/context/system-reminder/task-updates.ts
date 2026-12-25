import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { z } from 'zod';
import { reminderParts } from './batch';
import { BACKGROUND_CADENCE_INTERVAL, reminderCadence } from './cadence';
import { effectiveInterval, type ReminderPolicy } from './policy';
import { admitSystemReminder } from './admission';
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
  idleRounds: z.number().int().nonnegative().optional(),
  level: z.number().int().nonnegative().optional(),
});

function backgroundTaskDetails(message: AgentMessage) {
  if (message.role !== 'custom' || message.customType !== backgroundTaskMessage) return;
  const parsed = storedTasks.safeParse(message.details);
  if (!parsed.success) return;
  return {
    tasks: normalizeTasks(parsed.data.tasks),
    level: parsed.data.level ?? 0,
    ...(parsed.data.idleRounds !== undefined && { idleRounds: parsed.data.idleRounds }),
  };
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
  policy?: ReminderPolicy,
) {
  if (policy?.enabled === false) return;
  const current = normalizeTasks(tasks);
  let previous: ReturnType<typeof backgroundTaskDetails>;
  let compacted = false;
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (message.role === 'compactionSummary' || message.role === 'branchSummary') {
      compacted = true;
      break;
    }
    if (message.role !== 'custom') continue;
    const part = reminderParts(message).find((item) => item.customType === backgroundTaskMessage);
    if (!part) continue;
    previous = backgroundTaskDetails(part);
    break;
  }
  if (previous && sameTasks(previous.tasks, current)) {
    if (!current.length) return;
    const cadence = reminderCadence(messages, {
      customType: backgroundTaskMessage,
      interval: BACKGROUND_CADENCE_INTERVAL,
      inspectionTools: ['task_list', 'task_output'],
    });
    const level = cadence.lastInspectionIndex > cadence.lastReminderIndex ? 0 : previous.level;
    const interval = effectiveInterval(level, policy?.intervals, [BACKGROUND_CADENCE_INTERVAL])!;
    if (cadence.iterations < interval) return;
    const content = systemReminderService.build({
      backgroundTasks: current,
      backgroundTaskAge: cadence.iterations,
    });
    return {
      role: 'custom' as const,
      customType: backgroundTaskMessage,
      content,
      display: false,
      details: {
        tasks: current,
        idleRounds: cadence.iterations,
        ...(policy?.intervals && { level: level + 1 }),
      },
      timestamp: Date.now(),
    };
  }
  if (!previous && !current.length && !compacted) return;
  const content = systemReminderService.build({ backgroundTasks: current });
  if (
    !admitSystemReminder({
      messages,
      candidate: { customType: backgroundTaskMessage, content },
      supersede: true,
    }).admit
  )
    return;
  return {
    role: 'custom' as const,
    customType: backgroundTaskMessage,
    content,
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
    render: () =>
      systemReminderService.build({
        backgroundTasks: details.tasks,
        ...(details.idleRounds !== undefined && { backgroundTaskAge: details.idleRounds }),
      }),
  };
}
