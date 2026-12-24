import type { AssistantMessage } from '@earendil-works/pi-ai';
import { normalizeUsage } from './usage-normalize';

export interface CalibrationModel {
  id: string;
  provider: string;
  api?: string;
  baseUrl?: string;
}

export interface CalibrationEstimate {
  localTokens: number;
  tokens: number;
  adjustment: number;
  ratio: number;
  confidence: number;
  samples: number;
  applied: boolean;
}

export interface CalibrationSample {
  local: number;
  actual: number;
  at: number;
}

export interface CalibrationRecord {
  route: string;
  provider: string;
  api?: string;
  model: string;
  samples: number;
  localTokens: number;
  actualTokens: number;
  biasTokens: number;
  biasPercent: number;
  slope: number;
  intercept: number;
  confidence: number;
  residualTokens: number;
  latestAt: number;
}

interface RouteState {
  route: string;
  provider: string;
  api?: string;
  model: string;
  toolsMeasured: boolean;
  samples: CalibrationSample[];
  rejected: number;
}

interface PendingRequest {
  route: string;
  provider: string;
  api?: string;
  model: string;
  toolsMeasured: boolean;
  localTokens: number;
  at: number;
}

const maxSamples = 24;
const pendingLifetimeMs = 10 * 60_000;
const minLocalTokens = 16;
const minActualTokens = 1;

export function calibrationRoute(model: CalibrationModel) {
  return JSON.stringify([model.provider, model.api ?? '', model.id, model.baseUrl ?? '']);
}

function routeFields(model: CalibrationModel) {
  return {
    route: calibrationRoute(model),
    provider: model.provider,
    ...(model.api && { api: model.api }),
    model: model.id,
  };
}

function sameModel(
  pending: PendingRequest,
  reply: Pick<AssistantMessage, 'provider' | 'api' | 'model'>,
) {
  return (
    pending.provider === reply.provider &&
    pending.model === reply.model &&
    (pending.api ?? '') === (reply.api ?? '')
  );
}

interface Fit {
  slope: number;
  intercept: number;
  confidence: number;
  residual: number;
}

function clamp(value: number, minimum: number, maximum: number) {
  return Math.min(maximum, Math.max(minimum, value));
}

function fitSamples(samples: readonly CalibrationSample[]): Fit {
  const count = samples.length;
  if (count < 2) return { slope: 1, intercept: 0, confidence: 0, residual: 0 };
  const meanLocal = samples.reduce((sum, sample) => sum + sample.local, 0) / count;
  const meanActual = samples.reduce((sum, sample) => sum + sample.actual, 0) / count;
  let variance = 0;
  let covariance = 0;
  for (const sample of samples) {
    const dx = sample.local - meanLocal;
    variance += dx * dx;
    covariance += dx * (sample.actual - meanActual);
  }
  let slope = 1;
  let intercept = meanActual - meanLocal;
  const threshold = Math.max(32, meanLocal * 0.02);
  if (count >= 3 && variance / count >= threshold * threshold) {
    slope = covariance / variance;
    if (!Number.isFinite(slope) || slope <= 0) slope = 1;
    intercept = meanActual - slope * meanLocal;
  }
  slope = clamp(slope, 0.8, 1.25);
  intercept = clamp(intercept, -Math.max(256, meanLocal * 0.15), Math.max(512, meanActual * 0.25));
  let residual = 0;
  for (const sample of samples)
    residual += Math.abs(sample.actual - (slope * sample.local + intercept));
  residual /= count;
  const accuracy = 1 / (1 + (residual / Math.max(1, meanActual)) * 8);
  const confidence = (count / (count + 4)) * accuracy;
  return { slope, intercept, confidence, residual };
}

function predictFor(
  samples: readonly CalibrationSample[],
  localTokens: number,
): CalibrationEstimate {
  const fit = fitSamples(samples);
  const raw = localTokens * fit.slope + fit.intercept;
  const upper = localTokens * 1.5 + 1024;
  const tokens = Math.max(0, Math.min(upper, Math.round(raw)));
  const adjustment = tokens - localTokens;
  const minimumAdjustment = Math.max(8, Math.round(localTokens * 0.005));
  const applied =
    samples.length >= 2 && fit.confidence >= 0.25 && Math.abs(adjustment) >= minimumAdjustment;
  return {
    localTokens,
    tokens: applied ? tokens : localTokens,
    adjustment: applied ? adjustment : 0,
    ratio: localTokens > 0 && applied ? tokens / localTokens : 1,
    confidence: fit.confidence,
    samples: samples.length,
    applied,
  };
}

export class UsageCalibration {
  private readonly states = new Map<string, RouteState>();
  private pending: PendingRequest | undefined;

  begin(model: CalibrationModel, localTokens: number, toolsMeasured = false) {
    if (!Number.isFinite(localTokens) || localTokens < minLocalTokens) {
      this.pending = undefined;
      return;
    }
    const fields = routeFields(model);
    this.pending = {
      ...fields,
      toolsMeasured,
      localTokens: Math.round(localTokens),
      at: Date.now(),
    };
  }

  cancel() {
    this.pending = undefined;
  }

  record(reply: AssistantMessage) {
    const pending = this.pending;
    if (!pending) return;
    if (!sameModel(pending, reply)) return;
    this.pending = undefined;
    if (Date.now() - pending.at > pendingLifetimeMs) return;
    if (
      reply.stopReason === 'error' ||
      reply.stopReason === 'aborted' ||
      reply.stopReason === 'pending'
    )
      return;
    const usage = normalizeUsage(reply.usage);
    if (!usage || usage.anomalies.includes('negative') || usage.anomalies.includes('non-finite'))
      return;
    const actual = usage.promptTokens;
    if (!Number.isSafeInteger(actual) || actual < minActualTokens) return;
    const ratio = actual / pending.localTokens;
    if (ratio < 0.25 || ratio > 4) return;
    const state = this.state(pending);
    if (state.toolsMeasured !== pending.toolsMeasured) {
      state.toolsMeasured = pending.toolsMeasured;
      state.samples = [];
    }
    state.samples.push({ local: pending.localTokens, actual, at: pending.at });
    if (state.samples.length > maxSamples)
      state.samples.splice(0, state.samples.length - maxSamples);
  }

  rejectPending() {
    const pending = this.pending;
    if (!pending) return;
    this.pending = undefined;
    this.state(pending).rejected++;
  }

  predict(model: CalibrationModel, localTokens: number): CalibrationEstimate {
    const tokens = Number.isFinite(localTokens) && localTokens > 0 ? Math.round(localTokens) : 0;
    if (!tokens) {
      return {
        localTokens: 0,
        tokens: 0,
        adjustment: 0,
        ratio: 1,
        confidence: 0,
        samples: 0,
        applied: false,
      };
    }
    const state = this.states.get(calibrationRoute(model));
    if (!state?.samples.length)
      return {
        localTokens: tokens,
        tokens,
        adjustment: 0,
        ratio: 1,
        confidence: 0,
        samples: 0,
        applied: false,
      };
    return predictFor(state.samples, tokens);
  }

  adjustMeasured<T extends { tokens: number; reported: number; trailing: number }>(
    model: CalibrationModel,
    measured: T,
  ): T {
    const state = this.states.get(calibrationRoute(model));
    if (!state?.samples.length) return measured;
    const fit = fitSamples(state.samples);
    if (state.samples.length < 2 || fit.confidence < 0.25) return measured;
    if (measured.reported > 0) {
      if (measured.trailing <= 0) return measured;
      const ratio = clamp(fit.slope, 0.8, 1.25);
      const trailing = Math.max(0, Math.round(measured.trailing * ratio));
      if (trailing === measured.trailing) return measured;
      return { ...measured, tokens: measured.reported + trailing, trailing };
    }
    const estimate = predictFor(state.samples, measured.tokens);
    if (!estimate.applied) return measured;
    return { ...measured, tokens: estimate.tokens };
  }

  records(): CalibrationRecord[] {
    const rows: CalibrationRecord[] = [];
    for (const state of this.states.values()) {
      if (!state.samples.length) continue;
      const fit = fitSamples(state.samples);
      const count = state.samples.length;
      const localTokens = Math.round(
        state.samples.reduce((sum, sample) => sum + sample.local, 0) / count,
      );
      const actualTokens = Math.round(
        state.samples.reduce((sum, sample) => sum + sample.actual, 0) / count,
      );
      const biasTokens = actualTokens - localTokens;
      rows.push({
        route: state.route,
        provider: state.provider,
        ...(state.api && { api: state.api }),
        model: state.model,
        samples: count,
        localTokens,
        actualTokens,
        biasTokens,
        biasPercent: localTokens > 0 ? Math.round((biasTokens * 1000) / localTokens) / 10 : 0,
        slope: Math.round(fit.slope * 1000) / 1000,
        intercept: Math.round(fit.intercept),
        confidence: Math.round(fit.confidence * 100) / 100,
        residualTokens: Math.round(fit.residual),
        latestAt: state.samples.at(-1)!.at,
      });
    }
    return rows.sort(
      (left, right) =>
        right.samples - left.samples ||
        right.latestAt - left.latestAt ||
        left.route.localeCompare(right.route),
    );
  }

  private state(pending: PendingRequest): RouteState {
    let state = this.states.get(pending.route);
    if (!state) {
      state = {
        route: pending.route,
        provider: pending.provider,
        ...(pending.api && { api: pending.api }),
        model: pending.model,
        toolsMeasured: pending.toolsMeasured,
        samples: [],
        rejected: 0,
      };
      this.states.set(pending.route, state);
    }
    return state;
  }
}
