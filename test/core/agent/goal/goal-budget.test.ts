import { expect, it } from 'vitest';
import { goalBudgetNotice } from '../../../../src/core/agent/goal/goal-budget';

function goal(overrides: Record<string, unknown> = {}) {
  return {
    objective: 'finish migration',
    status: 'active',
    rounds: 2,
    maxRounds: 20,
    budget: {
      limits: { tokens: 100 },
      grant: { tokens: 100 },
      tokens: 0,
      requests: 0,
      activeMs: 0,
      verify: false,
    },
    ...overrides,
  } as Parameters<typeof goalBudgetNotice>[0];
}

it('stays silent for inactive goals or budgets with headroom', () => {
  expect(goalBudgetNotice(undefined)).toBeUndefined();
  expect(goalBudgetNotice(goal({ status: 'paused' }))).toBeUndefined();
  expect(goalBudgetNotice(goal())).toBeUndefined();
  expect(goalBudgetNotice(goal({ budget: undefined }))).toBeUndefined();
});

const usage = (limits: object, used: object) =>
  goalBudgetNotice(
    goal({
      budget: {
        limits,
        grant: limits,
        tokens: 0,
        requests: 0,
        activeMs: 0,
        verify: false,
        ...used,
      },
    }),
  );

it('raises the pressure level from the most used limit', () => {
  const limits = { tokens: 1000, requests: 10 };
  expect(usage(limits, { tokens: 510, requests: 5 })).toContain('(watch)');
  expect(usage(limits, { tokens: 300, requests: 8 })).toContain('(tight)');
  expect(usage(limits, { tokens: 950, requests: 1 })).toContain('(critical)');
});

it('treats the final two minutes of a goal time limit as critical', () => {
  expect(usage({ seconds: 300 }, { activeMs: 180_000 })).toContain('(critical)');
  expect(usage({ seconds: 600 }, { activeMs: 520_000 })).toContain('(critical)');
  expect(usage({ seconds: 600 }, { activeMs: 460_000 })).toContain('(tight)');
});

it('repeats the same notice until the pressure level changes', () => {
  const limits = { tokens: 100_000, requests: 40, seconds: 3600 };
  const notices = Array.from({ length: 40 }, (_, used) =>
    usage(limits, { tokens: used * 1000, requests: used, activeMs: used * 1000 }),
  );
  expect(new Set(notices.filter(Boolean)).size).toBe(3);
});
