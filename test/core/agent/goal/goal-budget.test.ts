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

it('warns at half, tight and critical goal budget levels with rounded remaining values', () => {
  expect(
    goalBudgetNotice(
      goal({
        budget: {
          limits: { tokens: 1000, requests: 10 },
          grant: { tokens: 1000, requests: 10 },
          tokens: 510,
          requests: 5,
          activeMs: 0,
          verify: false,
        },
      }),
    ),
  ).toMatch(/^Goal budget \(watch\): 490 tokens left, 5 requests left\./);

  expect(
    goalBudgetNotice(
      goal({
        budget: {
          limits: { tokens: 1000, requests: 10 },
          grant: { tokens: 1000, requests: 10 },
          tokens: 300,
          requests: 8,
          activeMs: 0,
          verify: false,
        },
      }),
    ),
  ).toBe(
    'Goal budget (tight): 700 tokens left, 2 requests left. Finish the current step and leave room for verification and the final reply.',
  );

  expect(
    goalBudgetNotice(
      goal({
        budget: {
          limits: { tokens: 1000 },
          grant: { tokens: 1000 },
          tokens: 950,
          requests: 0,
          activeMs: 0,
          estimated: true,
          verify: false,
        },
      }),
    ),
  ).toBe(
    'Goal budget (critical): ~50 tokens left. Verify and finish now; automatic continuation stops when the budget runs out.',
  );
});

it('treats the final two minutes of a goal time limit as critical and formats compact durations', () => {
  expect(
    goalBudgetNotice(
      goal({
        budget: {
          limits: { seconds: 300 },
          grant: { seconds: 300 },
          tokens: 0,
          requests: 0,
          activeMs: 180_000,
          verify: false,
        },
      }),
    ),
  ).toContain('Goal budget (critical): 2m left.');

  expect(
    goalBudgetNotice(
      goal({
        budget: {
          limits: { seconds: 600 },
          grant: { seconds: 600 },
          tokens: 0,
          requests: 0,
          activeMs: 520_000,
          verify: false,
        },
      }),
    ),
  ).toContain('Goal budget (critical): 80s left.');

  expect(
    goalBudgetNotice(
      goal({
        budget: {
          limits: { seconds: 600 },
          grant: { seconds: 600 },
          tokens: 0,
          requests: 0,
          activeMs: 460_000,
          verify: false,
        },
      }),
    ),
  ).toContain('Goal budget (tight): 3m left.');
});
