import { z } from 'zod';
import type { AssistantMessage, TranscriptContext } from '@earendil-works/pi-ai';
import { sessionGoalSchema, type SessionGoal } from '../../protocol/agent';
import { t } from '../../protocol/i18n';
import { measuredTokens, messageTokens } from '../context/context-usage';
import type { Live } from '../session/live';
import { requirePiSync } from '../session/store';

export const GOAL_USAGE = 'nisyro-goal-usage';
const quantities = z.object({
  tokens: z.int().positive().optional(),
  requests: z.int().positive().optional(),
  seconds: z.int().positive().optional(),
});
export const budgetSchema = z.object({
  limits: quantities,
  grant: quantities,
  tokens: z.int().nonnegative(),
  requests: z.int().nonnegative(),
  activeMs: z.int().nonnegative(),
  estimated: z.boolean().optional(),
  verify: z.boolean(),
});
export const storedGoalSchema = sessionGoalSchema.extend({ budget: budgetSchema.optional() });
export type Goal = z.infer<typeof storedGoalSchema>;

const goalBudgetGuidance = {
  watch: 'Keep tool output and evidence concise; get_goal reports exact usage.',
  tight: 'Finish the current step and leave room for verification and the final reply.',
  critical: 'Verify and finish now; automatic continuation stops when the budget runs out.',
} as const;

function compactTokenCount(value: number) {
  if (value >= 1_000_000) return String(Math.floor(value / 100_000) / 10) + 'M';
  if (value >= 1000) return String(Math.round(value / 1000)) + 'k';
  return String(Math.floor(value));
}

function compactDuration(ms: number) {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  if (seconds <= 10) return String(seconds) + 's';
  if (seconds < 120) return String(Math.ceil(seconds / 10) * 10) + 's';
  return String(Math.ceil(seconds / 60)) + 'm';
}

export function goalBudgetNotice(goal: Goal | undefined) {
  if (!goal || goal.status !== 'active') return;
  const budget = goal.budget;
  if (!budget) return;
  const { limits, tokens, requests, activeMs } = budget;
  const reminders: { ratio: number; text: string }[] = [];
  let secondsRemaining: number | undefined;
  if (limits.tokens) {
    const remaining = Math.max(0, limits.tokens - tokens);
    reminders.push({
      ratio: tokens / limits.tokens,
      text: `${budget.estimated ? '~' : ''}${compactTokenCount(remaining)} tokens left`,
    });
  }
  if (limits.requests) {
    const remaining = Math.max(0, limits.requests - requests);
    reminders.push({
      ratio: requests / limits.requests,
      text: `${remaining} ${remaining === 1 ? 'request' : 'requests'} left`,
    });
  }
  if (limits.seconds) {
    const limitMs = limits.seconds * 1000;
    const remaining = Math.max(0, limitMs - activeMs);
    secondsRemaining = remaining;
    reminders.push({
      ratio: activeMs / limitMs,
      text: `${compactDuration(remaining)} left`,
    });
  }
  if (!reminders.length) return;
  const worst = Math.max(...reminders.map(({ ratio }) => ratio));
  const critical =
    worst >= 0.9 || (secondsRemaining !== undefined && secondsRemaining <= 120_000 && worst >= 0.5);
  const pressure = critical
    ? 'critical'
    : worst >= 0.75
      ? 'tight'
      : worst >= 0.5
        ? 'watch'
        : undefined;
  if (!pressure) return;
  return `Goal budget (${pressure}): ${reminders.map(({ text }) => text).join(', ')}. ${goalBudgetGuidance[pressure]}`;
}

export function goalOptions(input: string) {
  const limits: z.infer<typeof quantities> = {};
  let objective = input;
  let verify = false;
  while (objective.startsWith('--')) {
    const flag = /^--(tokens|requests|seconds|verify)?(?=\s|$)/.exec(objective);
    if (!flag) throw new Error(t('core.goal_options'));
    objective = objective.slice(flag[0].length).trimStart();
    const key = flag[1];
    if (!key) break;
    if (key === 'verify') {
      verify = true;
      continue;
    }
    const amount = /^\d+(?=\s|$)/.exec(objective)?.[0];
    if (!amount || !Number.isSafeInteger(Number(amount)) || Number(amount) < 1)
      throw new Error(t('core.goal_options'));
    if (key === 'tokens' || key === 'requests' || key === 'seconds') limits[key] = Number(amount);
    objective = objective.slice(amount.length).trimStart();
  }
  if (!objective) throw new Error(t('core.goal_options'));
  return {
    objective,
    budget: { limits, grant: { ...limits }, tokens: 0, requests: 0, activeMs: 0, verify },
  };
}

export function renewBudget(budget: Goal['budget']) {
  if (!budget) return;
  const { limits, grant, tokens, requests, activeMs } = budget;
  const next = { ...limits };
  if (limits.tokens && tokens >= limits.tokens) next.tokens = tokens + grant.tokens!;
  if (limits.requests && requests >= limits.requests) next.requests = requests + grant.requests!;
  if (limits.seconds && activeMs >= limits.seconds * 1000)
    next.seconds = Math.floor(activeMs / 1000) + grant.seconds!;
  return { ...budget, limits: next };
}

export function tickGoal(entry: Live) {
  const budget = entry.goal?.budget;
  if (budget && entry.goalClock) {
    const now = Math.floor(performance.now());
    budget.activeMs += Math.max(0, now - entry.goalClock.at);
    entry.goalClock.at = now;
  }
  return budget;
}

export function exhausted(budget: Goal['budget']) {
  if (!budget) return false;
  const { limits, tokens, requests, activeMs } = budget;
  return (
    tokens >= (limits.tokens ?? Infinity) ||
    requests >= (limits.requests ?? Infinity) ||
    activeMs >= (limits.seconds ?? Infinity) * 1000
  );
}

function persistGoalUsage(entry: Live, budget: NonNullable<Goal['budget']>) {
  if (entry.goal?.budget === budget)
    entry.session.sessionManager.appendCustomEntry(GOAL_USAGE, structuredClone(budget));
}

export function stopGoalClock(entry: Live) {
  tickGoal(entry);
  clearTimeout(entry.goalClock?.timer);
  delete entry.goalClock;
}

export function startGoalClock(entry: Live, expire: () => void) {
  const budget = entry.goal?.budget;
  if (!budget || entry.goal?.status !== 'active' || !entry.run || entry.goalClock) return;
  const clock: NonNullable<Live['goalClock']> = { at: Math.floor(performance.now()) };
  entry.goalClock = clock;
  const seconds = budget.limits.seconds;
  if (!seconds) return;
  const schedule = () => {
    tickGoal(entry);
    persistGoalUsage(entry, budget);
    const remaining = seconds * 1000 - budget.activeMs;
    if (remaining <= 0) expire();
    else clock.timer = setTimeout(schedule, Math.min(remaining, 5_000));
  };
  schedule();
}

export function recordGoalRequest(entry: Live, context: TranscriptContext) {
  const budget = tickGoal(entry);
  if (!budget) return;
  const checkpoint = () => {
    if (entry.goal?.budget !== budget) return;
    tickGoal(entry);
    persistGoalUsage(entry, budget);
  };
  budget.requests++;
  checkpoint();
  return (reply: AssistantMessage) => {
    const tokens = measuredTokens(reply);
    if (tokens) budget.tokens += tokens;
    else if (reply.content.length || reply.stopReason === 'stop') {
      const estimate = requirePiSync().estimateTokens;
      budget.tokens += [...context.messages, reply].reduce(
        (sum, message) =>
          sum +
          messageTokens(
            message,
            estimate,
            reply.model,
            entry.session.model?.inputLimits?.images?.resize,
            { id: reply.model },
          ),
        0,
      );
      budget.estimated = true;
    }
    checkpoint();
  };
}

export function goalView(goal: Goal | undefined): SessionGoal | undefined {
  if (!goal) return;
  const { budget, ...view } = goal;
  if (!budget || (!budget.verify && !Object.keys(budget.limits).length)) return view;
  const { limits, tokens, requests, activeMs } = budget;
  const amount = (used: number, limit?: number) => (limit ? `${used}/${limit}` : String(used));
  const usage = t('core.goal_usage', {
    value0: (budget.estimated ? '~' : '') + amount(tokens, limits.tokens),
    value1: amount(requests, limits.requests),
    value2: amount(Math.floor(activeMs / 1000), limits.seconds),
  });
  return {
    ...view,
    reason: [view.reason, usage, budget.verify && t('core.goal_verification')]
      .filter(Boolean)
      .join(' · '),
  };
}
