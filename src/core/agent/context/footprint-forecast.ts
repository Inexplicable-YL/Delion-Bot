import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { normalizeUsage } from './usage-normalize';

export interface ForecastLimits {
  window?: number;
  inputLimit?: number;
  autoCompactAt?: number;
  currentTokens?: number;
}

export interface ForecastStep {
  position: number;
  turn: number;
  timestamp: number;
  prompt: number;
  context: number;
  output: number;
  cacheRead: number;
  cacheReadPercent: number;
  delta?: number;
}

export type ForecastRisk = 'unknown' | 'low' | 'watch' | 'medium' | 'high' | 'exceeded';

function round(value: number) {
  return Math.round(value);
}

function mean(values: readonly number[]) {
  if (!values.length) return undefined;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function median(values: readonly number[]) {
  if (!values.length) return undefined;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function segmentSteps(messages: readonly AgentMessage[]) {
  const steps: ForecastStep[] = [];
  let turn = 0;
  let previousContext: number | undefined;
  for (let position = 0; position < messages.length; position++) {
    const message = messages[position]!;
    if (message.role === 'compactionSummary' || message.role === 'branchSummary') {
      steps.length = 0;
      turn = 0;
      previousContext = undefined;
      continue;
    }
    if (message.role === 'user') {
      turn++;
      continue;
    }
    if (message.role !== 'assistant') continue;
    if (message.stopReason === 'error' || message.stopReason === 'aborted') continue;
    const usage = normalizeUsage(message.usage);
    if (!usage || !usage.valid || usage.promptTokens <= 0) continue;
    const cacheReadPercent = Math.round((usage.cacheRead * 100) / usage.promptTokens);
    steps.push({
      position,
      turn,
      timestamp: message.timestamp,
      prompt: usage.promptTokens,
      context: usage.contextTokens,
      output: usage.output,
      cacheRead: usage.cacheRead,
      cacheReadPercent,
      ...(previousContext !== undefined && { delta: usage.contextTokens - previousContext }),
    });
    previousContext = usage.contextTokens;
  }
  return steps;
}

export function forecastContext(messages: readonly AgentMessage[], limits: ForecastLimits = {}) {
  const steps = segmentSteps(messages);
  const last = steps.at(-1);
  const threshold =
    limits.inputLimit && limits.inputLimit > 0
      ? limits.autoCompactAt !== undefined && limits.autoCompactAt > 0
        ? Math.min(limits.inputLimit, limits.autoCompactAt)
        : limits.inputLimit
      : limits.window && limits.window > 0
        ? limits.window
        : undefined;
  const currentTokens =
    limits.currentTokens !== undefined && limits.currentTokens >= 0
      ? Math.round(limits.currentTokens)
      : last
        ? last.context
        : undefined;
  const roundDeltas: number[] = [];
  for (let index = 1; index < steps.length; index++)
    roundDeltas.push(steps[index]!.context - steps[index - 1]!.context);
  const turnEnds = new Map<number, number>();
  for (const step of steps) turnEnds.set(step.turn, step.context);
  const turnValues = [...turnEnds.values()];
  const turnDeltas: number[] = [];
  for (let index = 1; index < turnValues.length; index++)
    turnDeltas.push(turnValues[index]! - turnValues[index - 1]!);
  const averageRoundGrowth = mean(roundDeltas);
  const medianRoundGrowth = median(roundDeltas);
  const averageTurnGrowth = mean(turnDeltas);
  const recentWindow = roundDeltas.slice(-4);
  const recentGrowth = mean(recentWindow);
  const growthPerRound =
    recentGrowth !== undefined
      ? round(recentGrowth)
      : averageRoundGrowth !== undefined
        ? round(averageRoundGrowth)
        : undefined;
  const measuredRounds = steps.length;
  const measuredTurns = turnEnds.size;
  const roundsPerTurn =
    measuredTurns > 0 ? Math.max(1, Math.round(measuredRounds / measuredTurns)) : undefined;
  const remaining =
    threshold !== undefined && currentTokens !== undefined
      ? Math.max(0, threshold - currentTokens)
      : undefined;
  const roundsRemaining =
    remaining !== undefined && growthPerRound !== undefined && growthPerRound > 0
      ? Math.floor(remaining / growthPerRound)
      : undefined;
  const turnsRemaining =
    roundsRemaining !== undefined && roundsPerTurn !== undefined && roundsPerTurn > 0
      ? Math.floor(roundsRemaining / roundsPerTurn)
      : undefined;
  const projectedNextContext =
    currentTokens !== undefined && growthPerRound !== undefined
      ? Math.max(currentTokens, currentTokens + growthPerRound)
      : currentTokens;
  let risk: ForecastRisk = 'unknown';
  if (threshold !== undefined && currentTokens !== undefined) {
    if (currentTokens >= threshold) risk = 'exceeded';
    else if (
      (roundsRemaining !== undefined && roundsRemaining <= 1) ||
      (projectedNextContext !== undefined && projectedNextContext >= threshold)
    )
      risk = 'high';
    else if (
      (turnsRemaining !== undefined && turnsRemaining <= 3) ||
      (roundsRemaining !== undefined && roundsRemaining <= 4)
    )
      risk = 'medium';
    else if (turnsRemaining !== undefined && turnsRemaining <= 6) risk = 'watch';
    else if (roundsRemaining !== undefined) risk = 'low';
  }
  const promptTotal = steps.reduce((sum, step) => sum + step.prompt, 0);
  const cacheReadTotal = steps.reduce((sum, step) => sum + step.cacheRead, 0);
  const outputTotal = steps.reduce((sum, step) => sum + step.output, 0);
  const outputTokensPerRound = steps.length ? round(outputTotal / steps.length) : undefined;
  const roundGrowthMin = roundDeltas.length ? round(Math.min(...roundDeltas)) : undefined;
  const roundGrowthMax = roundDeltas.length ? round(Math.max(...roundDeltas)) : undefined;
  return {
    summary: {
      samples: steps.length,
      measuredTurns,
      ...(roundDeltas.length > 0 && { deltaSamples: roundDeltas.length }),
      ...(threshold !== undefined && { threshold }),
      ...(currentTokens !== undefined && { currentTokens }),
      ...(remaining !== undefined && { remaining }),
      ...(growthPerRound !== undefined && { growthPerRound }),
      ...(averageRoundGrowth !== undefined && { averageRoundGrowth: round(averageRoundGrowth) }),
      ...(medianRoundGrowth !== undefined && { medianRoundGrowth: round(medianRoundGrowth) }),
      ...(averageTurnGrowth !== undefined && { averageTurnGrowth: round(averageTurnGrowth) }),
      ...(roundGrowthMin !== undefined && { roundGrowthMin }),
      ...(roundGrowthMax !== undefined && { roundGrowthMax }),
      ...(outputTokensPerRound !== undefined && { outputTokensPerRound }),
      ...(roundsPerTurn !== undefined && { roundsPerTurn }),
      ...(roundsRemaining !== undefined && { roundsRemaining }),
      ...(turnsRemaining !== undefined && { turnsRemaining }),
      ...(projectedNextContext !== undefined && { projectedNextContext }),
      ...(promptTotal > 0 && {
        cacheReadPercent: Math.min(100, Math.round((cacheReadTotal * 100) / promptTotal)),
      }),
      risk,
    },
    steps,
  };
}

export function forecastNotice(forecast: ReturnType<typeof forecastContext>['summary']) {
  if (forecast.risk === 'unknown' || forecast.risk === 'low' || forecast.risk === 'exceeded')
    return;
  if (forecast.risk === 'high' && forecast.roundsRemaining === 0)
    return 'The next request may cross the compaction threshold. Summarize or trim before adding large tool output.';
  const remaining =
    forecast.roundsRemaining !== undefined
      ? ` about ${forecast.roundsRemaining} request${forecast.roundsRemaining === 1 ? '' : 's'} remain before the compaction threshold`
      : '';
  const perRound =
    forecast.growthPerRound !== undefined
      ? `Context has grown about ${Math.max(0, forecast.growthPerRound)} tokens per request`
      : 'Context growth is uneven';
  return `${perRound}${remaining}.`;
}
