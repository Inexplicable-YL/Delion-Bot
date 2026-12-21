import { t as i18nT } from './i18n';
import type { LlmModelSettings } from './llm';

export const LLM_MODEL_LIMIT = 64;
export const LLM_DEFAULT_CONTEXT_WINDOW = 256000;
export const LLM_DEFAULT_OUTPUT_TOKENS = 32000;
export const LLM_DEFAULT_FIRST_EVENT_TIMEOUT_MS = 300_000;
export const LLM_DEFAULT_STREAM_IDLE_TIMEOUT_MS = 3_600_000;
export const LLM_DEFAULT_REQUEST_TIMEOUT_MS = 4_500_000;

export type LlmModelTimeouts = Pick<
  LlmModelSettings,
  'firstEventTimeoutMs' | 'streamIdleTimeoutMs' | 'requestTimeoutMs'
>;

export function llmModelTimeouts(settings: LlmModelSettings): LlmModelTimeouts {
  const { firstEventTimeoutMs, streamIdleTimeoutMs, requestTimeoutMs } = settings;
  return {
    ...(firstEventTimeoutMs && { firstEventTimeoutMs }),
    ...(streamIdleTimeoutMs && { streamIdleTimeoutMs }),
    ...(requestTimeoutMs && { requestTimeoutMs }),
  };
}

export function llmLimitError(
  settings: Pick<LlmModelSettings, 'contextWindow' | 'maxOutputTokens'>,
  defaults: { contextWindow: number; maxOutputTokens: number },
): string | null {
  if (settings.contextWindow === undefined && settings.maxOutputTokens === undefined) return null;
  const context = settings.contextWindow ?? defaults.contextWindow;
  const output = settings.maxOutputTokens ?? defaults.maxOutputTokens;
  return output < context
    ? null
    : i18nT('core.the_maximum_output_must', { value0: output, value1: context });
}

export function llmModelSettings(
  provider: { modelConfigs?: Record<string, LlmModelSettings> },
  model: string,
): LlmModelSettings & { effortLevels: string[] } {
  const settings = provider.modelConfigs?.[model] ?? {};
  const effortLevels = settings.effortLevels ?? [];
  const preferred = settings.effort;
  const effort = preferred && effortLevels.includes(preferred) ? preferred : effortLevels[0];
  return { ...settings, effortLevels, effort };
}

export const reasoningEffortLevels = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
] as const;
