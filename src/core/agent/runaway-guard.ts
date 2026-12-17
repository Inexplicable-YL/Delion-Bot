import { createHash } from 'node:crypto';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

export const RUNAWAY_REMIND_AFTER = 3;
export const RUNAWAY_STOP_AFTER = 5;

const REMINDER = `[runaway guard] This exact call has now returned the same result ${RUNAWAY_REMIND_AFTER} times. Repeating it will not change the outcome. Use what you already have, change the approach, or tell the user what is blocking you. This reminder applies to the current turn only; do not save it to memory.`;

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, stable(item)]),
    );
  return value;
}

const fingerprint = (...parts: unknown[]) =>
  createHash('sha256')
    .update(JSON.stringify(stable(parts)))
    .digest('hex');

const waits = (toolName: string, input: Record<string, unknown>) =>
  toolName === 'task_output' && input.wait === true;

export function guardRunaway(api: ExtensionAPI, onStop: (toolName: string) => void) {
  const streaks = new Map<string, { result: string; count: number; step: number }>();
  const reminders = new Set<string>();
  let step = 0;
  let stopped = false;
  const stopReason = `[runaway guard] Stopped: the same call returned the same result ${RUNAWAY_STOP_AFTER - 1} times in a row. End the turn and tell the user what is blocking you.`;
  api.on('agent_start', () => {
    streaks.clear();
    reminders.clear();
    stopped = false;
  });
  api.on('turn_start', () => {
    step += 1;
  });
  api.on('tool_call', ({ toolName, input }) => {
    if (stopped) return { block: true, reason: stopReason, terminate: true };
    const streak = streaks.get(fingerprint(toolName, input));
    if (!streak || streak.count < RUNAWAY_STOP_AFTER - 1 || waits(toolName, input)) return;
    stopped = true;
    onStop(toolName);
    return { block: true, reason: stopReason, terminate: true };
  });
  api.on(
    'tool_result',
    ({ toolName, toolCallId, parentToolCallId, input, content, structuredContent, isError }) => {
      if (stopped) return;
      const action = fingerprint(toolName, input);
      const result = fingerprint(content, structuredContent, isError);
      const previous = streaks.get(action);
      const count =
        previous && previous.result === result && step - previous.step <= 2
          ? previous.count + 1
          : 1;
      streaks.set(action, { result, count, step });
      const remind = reminders.delete(toolCallId) || count === RUNAWAY_REMIND_AFTER;
      if (!remind) return;
      if (parentToolCallId) {
        reminders.add(parentToolCallId);
        return;
      }
      return {
        content: [...content, { type: 'text' as const, text: REMINDER }],
        structuredContent,
      };
    },
  );
}
