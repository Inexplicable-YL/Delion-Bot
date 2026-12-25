import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { renderTodoReminder } from './todo-content';
import { admitSystemReminder, type ReminderBudget } from './admission';
import { effectiveInterval, type ReminderPolicy } from './policy';
import { reminderFingerprint } from './state';
import { todoReminderType, type TodoProgress, type TodoMarker } from './todo-history';

export const TODO_STALE_USER_MESSAGES = 3;
export const TODO_CADENCE_INTERVAL = 10;
export const TODO_COMPLETION_TURNS = 5;

type Trigger = TodoMarker['reason'];
type Suppression = 'disabled' | 'stale' | 'settled' | 'interval' | 'over-budget' | 'empty';
type TodoPolicy = ReminderPolicy & {
  staleUserMessages?: number;
  completionTurns?: number;
};

export function todoTrigger(
  progress: TodoProgress,
  policy: TodoPolicy = {},
): { fire: Trigger } | { skip: Suppression } {
  if (policy.enabled === false) return { skip: 'disabled' };
  if (!progress.snapshot.summary.active) {
    if (progress.lastActive && !progress.announced && !progress.recovered)
      return { fire: 'settled' };
    return { skip: 'settled' };
  }
  if (progress.users >= (policy.staleUserMessages ?? TODO_STALE_USER_MESSAGES))
    return { skip: 'stale' };
  if (progress.recovered) return { fire: 'recovered' };
  if (!progress.announced) return { fire: 'active' };
  const gap = effectiveInterval(progress.level, policy.intervals, [TODO_CADENCE_INTERVAL])!;
  if (progress.iterations >= gap && progress.sinceReminder >= gap) return { fire: 'cadence' };
  if (progress.sinceUserReminder >= (policy.completionTurns ?? TODO_COMPLETION_TURNS))
    return { fire: 'active' };
  return { skip: 'interval' };
}

export function todoUpdate(input: {
  progress?: TodoProgress;
  messages: readonly AgentMessage[];
  policy?: TodoPolicy;
  ptc: boolean;
  budget?: () => ReminderBudget;
  now: number;
}) {
  const { progress, messages, policy, ptc, budget, now } = input;
  if (!progress) return { skip: 'empty' } as const;
  const trigger = todoTrigger(progress, policy);
  if ('skip' in trigger) return trigger;
  const reason = trigger.fire;
  const available = budget?.();
  for (const compact of [false, true]) {
    const content = renderTodoReminder(progress, reason, ptc, compact);
    const candidate = { customType: todoReminderType, content };
    const decision = admitSystemReminder({
      messages,
      candidate,
      budget: available,
      supersede: true,
    });
    if (!decision.admit) continue;
    const details: TodoMarker = {
      version: 1,
      compact,
      ptc,
      source: progress.snapshot.entryId,
      revision: progress.snapshot.revision,
      reason,
      level: progress.level + Number(reason === 'cadence'),
      iterations: progress.iterations,
      users: progress.users,
      fingerprint: reminderFingerprint(todoReminderType, content),
    };
    return {
      message: { ...candidate, role: 'custom' as const, display: false, details, timestamp: now },
    };
  }
  return { skip: 'over-budget' } as const;
}
