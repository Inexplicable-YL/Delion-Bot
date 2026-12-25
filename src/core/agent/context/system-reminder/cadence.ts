import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { reminderSegmentStart } from './state';
import { reminderParts } from './batch';

export const BACKGROUND_CADENCE_INTERVAL = 8;

const taskInspectionTools = ['task_list', 'task_output'];

export interface ReminderCadenceRule {
  customType: string;
  interval: number;
  inspectionTools?: readonly string[];
  countTurns?: boolean;
}

export interface ReminderCadenceState {
  customType: string;
  interval: number;
  start: number;
  iterations: number;
  turns: number;
  lastReminderIndex: number;
  lastInspectionIndex: number;
  baseline: number;
  due: boolean;
}

function messageHasTool(message: AgentMessage, names: ReadonlySet<string>) {
  if (message.role === 'assistant')
    return message.content.some((block) => block.type === 'toolCall' && names.has(block.name));
  return (
    message.role === 'toolResult' &&
    (names.has(message.toolName) ||
      (message.toolName === 'run_code' &&
        message.nestedCalls?.calls.some((call) => names.has(call.name) && call.status === 'ok')))
  );
}

function countsAsIteration(message: AgentMessage) {
  return message.role === 'assistant' && message.content.some((block) => block.type === 'toolCall');
}

export function reminderCadence(
  messages: readonly AgentMessage[],
  rule: ReminderCadenceRule,
): ReminderCadenceState {
  const start = reminderSegmentStart(messages);
  const tools = new Set(rule.inspectionTools ?? []);
  let latestReminder = -1;
  let latestInspection = -1;
  for (let index = start; index < messages.length; index++) {
    const message = messages[index]!;
    if (
      message.role === 'custom' &&
      reminderParts(message).some((part) => part.customType === rule.customType)
    )
      latestReminder = index;
    if (tools.size && messageHasTool(message, tools)) latestInspection = index;
  }
  const baseline = Math.max(start - 1, latestReminder, latestInspection);
  let iterations = 0;
  let turns = 0;
  for (let index = baseline + 1; index < messages.length; index++) {
    const message = messages[index]!;
    if (countsAsIteration(message)) iterations++;
    if (message.role === 'user') turns++;
  }
  const due =
    rule.interval > 0 && (rule.countTurns ? turns >= rule.interval : iterations >= rule.interval);
  return {
    customType: rule.customType,
    interval: rule.interval,
    start,
    iterations,
    turns,
    lastReminderIndex: latestReminder,
    lastInspectionIndex: latestInspection,
    baseline,
    due,
  };
}

export function backgroundTaskCadence(
  messages: readonly AgentMessage[],
  interval = BACKGROUND_CADENCE_INTERVAL,
) {
  const cadence = reminderCadence(messages, {
    customType: 'nisyro-background-tasks',
    interval,
    inspectionTools: taskInspectionTools,
  });
  return { iterations: cadence.iterations, due: cadence.due };
}
