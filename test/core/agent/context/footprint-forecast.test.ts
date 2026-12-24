import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { getCurrentSystemMessage } from '@earendil-works/pi-ai';
import { estimateTokens } from '@earendil-works/pi-coding-agent';
import { expect, it } from 'vitest';
import {
  forecastContext,
  forecastNotice,
} from '../../../../src/core/agent/context/footprint-forecast';
import { budgetReport } from '../../../../src/core/agent/context/report/budget';
import { inspectProjection } from '../../../../src/core/agent/context/report/projection';
import { preloadPi } from '../../../../src/core/agent/session/store';

const user = (timestamp: number, text = 'next') =>
  ({ role: 'user', content: text, timestamp }) as AgentMessage;

function assistant(timestamp: number, prompt: number, output = 100, cacheRead = 0) {
  return {
    role: 'assistant',
    api: 'openai-completions',
    provider: 'local',
    model: 'one',
    timestamp,
    stopReason: 'stop',
    content: [{ type: 'text', text: 'ok' }],
    usage: {
      input: prompt - cacheRead,
      cacheRead,
      cacheWrite: 0,
      output,
      totalTokens: prompt + output,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  } as AgentMessage;
}

it('forecasts context growth per request and turn against the compaction limit', () => {
  const messages = [
    user(1),
    assistant(2, 1000),
    user(3),
    assistant(4, 1600),
    user(5),
    assistant(6, 2200),
  ];
  const forecast = forecastContext(messages, {
    inputLimit: 20000,
    currentTokens: 2300,
  });
  expect(forecast.summary).toMatchObject({
    samples: 3,
    measuredTurns: 3,
    threshold: 20000,
    currentTokens: 2300,
    remaining: 17700,
    growthPerRound: 600,
    averageRoundGrowth: 600,
    medianRoundGrowth: 600,
    averageTurnGrowth: 600,
    roundsPerTurn: 1,
    roundsRemaining: 29,
    turnsRemaining: 29,
    risk: 'low',
  });
  expect(forecastNotice(forecast.summary)).toBeUndefined();
  const high = forecastContext(messages, { inputLimit: 20000, currentTokens: 19500 });
  expect(high.summary).toMatchObject({ remaining: 500, roundsRemaining: 0, risk: 'high' });
  expect(forecastNotice(high.summary)).toContain('next request may cross');
  expect(forecastContext(messages, { inputLimit: 20000, currentTokens: 20500 }).summary.risk).toBe(
    'exceeded',
  );
});

it('resets measurements after a compaction summary and honors auto-compaction limits', () => {
  const messages = [
    user(1),
    assistant(2, 1000),
    { role: 'compactionSummary', summary: 'previous', timestamp: 3 } as AgentMessage,
    user(4),
    assistant(5, 500),
  ];
  expect(
    forecastContext(messages, {
      inputLimit: 20000,
      autoCompactAt: 8000,
      currentTokens: 600,
    }).summary,
  ).toMatchObject({
    samples: 1,
    threshold: 8000,
    risk: 'unknown',
  });
  const report = budgetReport(messages, {
    inputLimit: 20000,
    autoCompactAt: 8000,
    currentTokens: 600,
  });
  expect(report.summary.forecast).toMatchObject({ samples: 1, threshold: 8000 });
});

it('reports forecast steps with output, cache reads, and growth deltas', async () => {
  await preloadPi();
  const messages = [
    user(1),
    assistant(2, 1000, 100, 200),
    user(3),
    assistant(4, 1600, 100, 700),
    user(5),
    assistant(6, 2200, 100),
  ];
  const forecast = forecastContext(messages, { inputLimit: 20000, currentTokens: 2300 });
  expect(forecast.steps).toMatchObject([
    { position: 1, turn: 1, prompt: 1000, context: 1100, output: 100, cacheRead: 200 },
    { position: 3, turn: 2, prompt: 1600, context: 1700, output: 100, cacheRead: 700, delta: 600 },
    { position: 5, turn: 3, prompt: 2200, context: 2300, output: 100, cacheRead: 0, delta: 600 },
  ]);
  expect(forecast.summary).toMatchObject({
    deltaSamples: 2,
    roundGrowthMin: 600,
    roundGrowthMax: 600,
    outputTokensPerRound: 100,
    cacheReadPercent: 19,
  });
  const report = JSON.parse(
    inspectProjection(
      { context: 'forecast' },
      [],
      messages,
      {
        id: 'one',
        provider: 'local',
        api: 'openai-completions',
        contextWindow: 32000,
        maxTokens: 4096,
      },
      estimateTokens,
      getCurrentSystemMessage,
    ).content[0]!.text,
  );
  expect(report).toMatchObject({
    context: 'forecast',
    forecast: {
      samples: 3,
      deltaSamples: 2,
      roundGrowthMin: 600,
      roundGrowthMax: 600,
      outputTokensPerRound: 100,
      cacheReadPercent: 19,
    },
    total: 3,
  });
  expect(report.items[0]).toMatchObject({
    position: 5,
    turn: 3,
    prompt: 2200,
    context: 2300,
    delta: 600,
  });
});
