import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { runtimeContextDetails } from '../runtime-context';
import { shortLabel } from '../text-navigation';
import { forecastContext, type ForecastLimits } from '../footprint-forecast';

function amount(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

export function budgetReport(messages: readonly AgentMessage[], limits: ForecastLimits = {}) {
  const rows = [];
  const turnPrompts = new Map<number, number>();
  let turn = 0;
  let pressureUpdates = 0;
  const pressureCounts: Record<string, number> = {};
  const pressureOrder = ['normal', 'watch', 'tight', 'critical'];
  let pressureTransitions = 0;
  let pressureEscalations = 0;
  let pressureRecoveries = 0;
  let minRemaining: number | undefined;
  let adviceUpdates = 0;
  let previousPressure: string | undefined;
  let latestPressure: string | undefined;
  let latestRemaining: number | undefined;
  let latestWindow: number | undefined;
  let latestInputLimit: number | undefined;
  let latestAutoCompactAt: number | undefined;
  let requests = 0;
  let peakPrompt = 0;
  let latestPrompt: number | undefined;
  for (const [position, message] of messages.entries()) {
    if (message.role === 'user') {
      turn++;
      continue;
    }
    if (message.role === 'custom') {
      const details = runtimeContextDetails(message);
      const budget = details?.budget;
      if (!details || !budget) continue;
      pressureUpdates++;
      pressureCounts[budget.pressure] = (pressureCounts[budget.pressure] ?? 0) + 1;
      if (previousPressure !== undefined && previousPressure !== budget.pressure) {
        pressureTransitions++;
        if (pressureOrder.indexOf(budget.pressure) > pressureOrder.indexOf(previousPressure))
          pressureEscalations++;
        else pressureRecoveries++;
      }
      previousPressure = budget.pressure;
      if (budget.advice) adviceUpdates++;
      latestPressure = budget.pressure;
      if (budget.remaining !== undefined) {
        latestRemaining = budget.remaining;
        minRemaining =
          minRemaining === undefined ? budget.remaining : Math.min(minRemaining, budget.remaining);
      }
      latestWindow = budget.window;
      latestInputLimit = budget.inputLimit;
      if (budget.autoCompactAt !== undefined) latestAutoCompactAt = budget.autoCompactAt;
      rows.push({
        position,
        turn,
        timestamp: message.timestamp,
        kind: 'pressure',
        pressure: budget.pressure,
        window: budget.window,
        inputLimit: budget.inputLimit,
        ...(budget.remaining !== undefined && { remaining: budget.remaining }),
        ...(budget.autoCompactAt !== undefined && { autoCompactAt: budget.autoCompactAt }),
        full: details.full,
        sections: Object.values(details.sections).filter((value) => typeof value === 'string')
          .length,
      });
      continue;
    }
    if (message.role !== 'assistant') continue;
    const usage = message.usage;
    const input = amount(usage?.input);
    const cacheRead = amount(usage?.cacheRead);
    const cacheWrite = amount(usage?.cacheWrite);
    const output = amount(usage?.output);
    const prompt = input + cacheRead + cacheWrite;
    if (prompt <= 0) continue;
    requests++;
    peakPrompt = Math.max(peakPrompt, prompt);
    latestPrompt = prompt;
    turnPrompts.set(turn, prompt);
    rows.push({
      position,
      turn,
      timestamp: message.timestamp,
      kind: 'request',
      provider: shortLabel(message.provider, 80),
      model: shortLabel(message.model, 128),
      prompt,
      input,
      cacheRead,
      cacheWrite,
      output,
      cachedPercent: Math.round(((cacheRead + cacheWrite) * 100) / prompt),
    });
  }
  const growth: number[] = [];
  let previous: number | undefined;
  for (const prompt of turnPrompts.values()) {
    if (previous !== undefined) growth.push(prompt - previous);
    previous = prompt;
  }
  const averageTurnGrowth = growth.length
    ? Math.round(growth.reduce((sum, value) => sum + value, 0) / growth.length)
    : undefined;
  const forecast = forecastContext(messages, limits).summary;
  return {
    rows: rows.reverse(),
    summary: {
      pressureUpdates,
      requests,
      turnsMeasured: turnPrompts.size,
      ...(pressureUpdates > 0 && {
        pressureCounts,
        ...(pressureTransitions > 0 && { pressureTransitions }),
        ...(pressureEscalations > 0 && { pressureEscalations }),
        ...(pressureRecoveries > 0 && { pressureRecoveries }),
        ...(minRemaining !== undefined && { minRemaining }),
        ...(adviceUpdates > 0 && { adviceUpdates }),
      }),
      ...(latestPressure !== undefined && { pressure: latestPressure }),
      ...(latestRemaining !== undefined && { remaining: latestRemaining }),
      ...(latestWindow !== undefined && { window: latestWindow }),
      ...(latestInputLimit !== undefined && { inputLimit: latestInputLimit }),
      ...(latestAutoCompactAt !== undefined && { autoCompactAt: latestAutoCompactAt }),
      ...(peakPrompt > 0 && { peakPrompt }),
      ...(latestPrompt !== undefined && { latestPrompt }),
      ...(averageTurnGrowth !== undefined && { averageTurnGrowth }),
      ...(forecast.samples > 0 && { forecast }),
    },
  };
}
