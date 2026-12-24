import { expect, it } from 'vitest';
import {
  isValidAutomaticCompactionThreshold,
  resolveCompactionBudgets,
  resolveCompactionProfile,
  resolveContextLimits,
} from '../../../../src/core/agent/context/provider-budget';

it('derives the provider input limit from the output reserve and half-window cap', () => {
  expect(resolveContextLimits({ contextWindow: 128_000, maxTokens: 32_000 })).toEqual({
    contextWindow: 128_000,
    maxOutputTokens: 32_000,
    reserveTokens: 32_000,
    providerInputLimit: 96_000,
  });
  expect(resolveContextLimits({ contextWindow: 8_000, maxTokens: 8_000 })).toMatchObject({
    reserveTokens: 4_000,
    providerInputLimit: 4_000,
  });
  expect(resolveContextLimits({ contextWindow: 200_000, maxTokens: 4_096 })).toMatchObject({
    reserveTokens: 16_384,
    providerInputLimit: 183_616,
  });
  expect(resolveContextLimits({ contextWindow: 0, maxTokens: 4_096 })).toEqual({
    contextWindow: 0,
    maxOutputTokens: 4_096,
    reserveTokens: 0,
    providerInputLimit: 0,
  });
});

it('applies a valid automatic threshold below the physical limit and ignores invalid settings', () => {
  const model = { contextWindow: 128_000, maxTokens: 32_000 };
  expect(
    resolveCompactionProfile({ ...model, autoCompactAt: 64_000, keepRecentTokens: 80_000 }),
  ).toMatchObject({
    automaticTriggerAt: 64_000,
    summaryWindow: 96_000,
    keepRecentTokens: 32_000,
  });
  expect(resolveCompactionProfile({ ...model, autoCompactAt: 120_000 })).toMatchObject({
    automaticTriggerAt: 96_000,
    keepRecentTokens: 0,
  });
  for (const invalid of [0, -1, 1.5, Number.NaN, 128_000, 200_000])
    expect(resolveCompactionProfile({ ...model, autoCompactAt: invalid }).automaticTriggerAt).toBe(
      96_000,
    );
  expect(isValidAutomaticCompactionThreshold(64_000, 128_000)).toBe(true);
  expect(isValidAutomaticCompactionThreshold(128_000, 128_000)).toBe(false);
});

it('scales segment, rebuild, handoff, trim and activity budgets from the active window', () => {
  expect(resolveCompactionBudgets(96_000)).toEqual({
    window: 96_000,
    keepRecentTokens: 0,
    segmentGroupTokens: 71_232,
    segmentRebuildBudget: 12_000,
    handoffBudget: 2048,
    trimBudget: 12_000,
    activityBudget: 3000,
  });
  expect(resolveCompactionBudgets(4096, 1000)).toEqual({
    window: 4096,
    keepRecentTokens: 1000,
    segmentGroupTokens: 2304,
    segmentRebuildBudget: 1024,
    handoffBudget: 256,
    trimBudget: 2048,
    activityBudget: 512,
  });
  expect(resolveCompactionBudgets(1024)).toMatchObject({
    segmentGroupTokens: 512,
    segmentRebuildBudget: 256,
    handoffBudget: 64,
    trimBudget: 512,
    activityBudget: 128,
  });
  expect(resolveCompactionBudgets(-10, -5)).toMatchObject({
    window: 0,
    keepRecentTokens: 0,
    segmentRebuildBudget: 0,
  });
});
