import type { AgentMessage } from '@earendil-works/pi-agent-core';

export const BACKGROUND_CADENCE_INTERVAL = 8;

const taskInspectionTools = new Set(['task_list', 'task_output']);

function segmentStart(messages: readonly AgentMessage[]) {
  return (
    messages.findLastIndex(
      (message) => message.role === 'compactionSummary' || message.role === 'branchSummary',
    ) + 1
  );
}

function hasTaskInspection(message: AgentMessage) {
  if (message.role === 'assistant')
    return message.content.some(
      (block) => block.type === 'toolCall' && taskInspectionTools.has(block.name),
    );
  return message.role === 'toolResult' && taskInspectionTools.has(message.toolName);
}

function countsAsIteration(message: AgentMessage) {
  return message.role === 'assistant' && message.content.some((block) => block.type === 'toolCall');
}

export function backgroundTaskCadence(
  messages: readonly AgentMessage[],
  interval = BACKGROUND_CADENCE_INTERVAL,
) {
  const start = segmentStart(messages);
  let latestReminder = -1;
  let latestInspection = -1;
  for (let index = start; index < messages.length; index++) {
    const message = messages[index]!;
    if (message.role === 'custom' && message.customType === 'nisyro-background-tasks')
      latestReminder = index;
    if (hasTaskInspection(message)) latestInspection = index;
  }
  const baseline = Math.max(latestReminder, latestInspection);
  let iterations = 0;
  for (let index = baseline + 1; index < messages.length; index++)
    if (countsAsIteration(messages[index]!)) iterations++;
  return { iterations, due: interval > 0 && iterations >= interval };
}
