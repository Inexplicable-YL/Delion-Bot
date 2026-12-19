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

const cycleReminder =
  '[runaway guard] Several rounds repeated the same sequence of tool calls and results. Reuse the evidence you have and try another approach if the task is not advancing. This applies to the current turn only.';
const longestCycle = 6;

type Streak = { result: string; count: number; step: number };

class ToolLoopHistory {
  private readonly streaks = new Map<string, Streak>();
  private readonly recent: string[] = [];
  private readonly round = new Map<string, string>();
  private step = 0;
  private skipRound = false;
  private cycleWarned = false;
  private expected?: string;

  beginRound() {
    this.expected = undefined;
    if (!this.round.size || this.skipRound) {
      this.recent.length = 0;
      this.cycleWarned = false;
    } else {
      this.recent.push(this.roundFingerprint());
      if (this.recent.length > longestCycle * RUNAWAY_REMIND_AFTER) this.recent.shift();
      this.expected = this.nextInCycle();
      if (!this.expected) this.cycleWarned = false;
    }
    this.round.clear();
    this.skipRound = false;
    this.step++;
    for (const [action, streak] of this.streaks)
      if (this.step - streak.step > 2) this.streaks.delete(action);
  }

  wait() {
    this.skipRound = true;
    this.streaks.clear();
  }

  blocked(action: string) {
    const prior = this.streaks.get(action);
    return prior && prior.step !== this.step && prior.count >= RUNAWAY_STOP_AFTER - 1;
  }

  observe(action: string, result: string) {
    const observed = this.round.get(action);
    if (observed !== undefined) {
      if (observed !== result) {
        this.streaks.delete(action);
        this.skipRound = true;
      }
      return;
    }
    this.round.set(action, result);
    const prior = this.streaks.get(action);
    const count = prior?.result === result ? prior.count + 1 : 1;
    this.streaks.set(action, { result, count, step: this.step });
    if (count === RUNAWAY_REMIND_AFTER) return REMINDER;
  }

  cycleReminder() {
    if (
      this.skipRound ||
      this.cycleWarned ||
      !this.expected ||
      this.roundFingerprint() !== this.expected
    )
      return;
    this.cycleWarned = true;
    return cycleReminder;
  }

  private roundFingerprint() {
    return fingerprint([...this.round].sort(([left], [right]) => left.localeCompare(right)));
  }

  private nextInCycle() {
    const trace = this.recent;
    for (
      let period = 3;
      period <= longestCycle && period * RUNAWAY_REMIND_AFTER <= trace.length;
      period++
    ) {
      const start = trace.length - period * RUNAWAY_REMIND_AFTER;
      const pattern = trace.slice(-period);
      if (new Set(pattern).size < 3) continue;
      if (trace.slice(start).every((item, index) => item === pattern[index % period]))
        return pattern[0];
    }
  }
}

export function guardRunaway(api: ExtensionAPI, onStop: (toolName: string) => void) {
  let history = new ToolLoopHistory();
  const reminders = new Set<string>();
  let stopped = false;
  const stopReason =
    '[runaway guard] Stopped: the same call returned the same result ' +
    (RUNAWAY_STOP_AFTER - 1) +
    ' times. End the turn and tell the user what is blocking you.';
  api.on('agent_start', () => {
    history = new ToolLoopHistory();
    reminders.clear();
    stopped = false;
  });
  api.on('turn_start', () => {
    history.beginRound();
    reminders.clear();
  });
  api.on('tool_call', ({ toolName, input }) => {
    if (stopped) return { block: true, reason: stopReason, terminate: true };
    if (waits(toolName, input)) {
      history.wait();
      return;
    }
    if (!history.blocked(fingerprint(toolName, input))) return;
    stopped = true;
    onStop(toolName);
    return { block: true, reason: stopReason, terminate: true };
  });
  api.on(
    'tool_result',
    ({ toolName, toolCallId, parentToolCallId, input, content, structuredContent, isError }) => {
      if (stopped || waits(toolName, input)) return;
      const repeated = history.observe(
        fingerprint(toolName, input),
        fingerprint(content, structuredContent, isError),
      );
      const reminder = reminders.delete(toolCallId) ? REMINDER : repeated;
      if (parentToolCallId) {
        if (reminder) reminders.add(parentToolCallId);
        return;
      }
      const text = reminder ?? history.cycleReminder();
      if (!text) return;
      return {
        content: [...content, { type: 'text' as const, text }],
        structuredContent,
      };
    },
  );
}
