export const MIN_COMPACTION_RESERVE = 16_384;

export interface ContextLimitInput {
  contextWindow: number;
  maxTokens: number;
}

export interface ContextLimits {
  contextWindow: number;
  maxOutputTokens: number;
  reserveTokens: number;
  providerInputLimit: number;
}

export interface CompactionProfileInput extends ContextLimitInput {
  autoCompactAt?: number;
  keepRecentTokens?: number;
}

export interface CompactionBudgets {
  window: number;
  keepRecentTokens: number;
  segmentGroupTokens: number;
  segmentRebuildBudget: number;
  handoffBudget: number;
  trimBudget: number;
  activityBudget: number;
}

export interface CompactionProfile extends ContextLimits, CompactionBudgets {
  automaticTriggerAt: number;
  summaryWindow: number;
}

function positiveInteger(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

export function isValidAutomaticCompactionThreshold(
  value: unknown,
  contextWindow: number,
): value is number {
  const threshold = positiveInteger(value);
  return threshold > 0 && contextWindow > 0 && threshold < contextWindow;
}

export function resolveContextLimits(input: ContextLimitInput): ContextLimits {
  const contextWindow = Math.max(0, Math.floor(input.contextWindow) || 0);
  const maxOutputTokens = Math.max(0, Math.floor(input.maxTokens) || 0);
  if (!contextWindow) {
    return { contextWindow: 0, maxOutputTokens, reserveTokens: 0, providerInputLimit: 0 };
  }
  const reserve = Math.min(
    Math.max(MIN_COMPACTION_RESERVE, maxOutputTokens),
    Math.floor(contextWindow / 2),
  );
  return {
    contextWindow,
    maxOutputTokens,
    reserveTokens: reserve,
    providerInputLimit: Math.max(0, contextWindow - reserve),
  };
}

export function resolveCompactionBudgets(
  window: number,
  keepRecentTokens?: number,
): CompactionBudgets {
  const normalized = Math.max(0, Math.floor(window) || 0);
  const recent = positiveInteger(keepRecentTokens);
  return {
    window: normalized,
    keepRecentTokens: recent ? Math.min(recent, Math.floor(normalized / 2)) : 0,
    segmentGroupTokens: Math.max(512, Math.floor((normalized - 1024) * 0.75)),
    segmentRebuildBudget: Math.min(12_000, Math.floor(normalized / 4)),
    handoffBudget: Math.min(2048, Math.floor(normalized / 16)),
    trimBudget: Math.max(512, Math.min(12_000, Math.floor(normalized / 2))),
    activityBudget: Math.min(3000, Math.max(128, Math.floor(normalized / 8))),
  };
}

export function resolveCompactionProfile(input: CompactionProfileInput): CompactionProfile {
  const limits = resolveContextLimits(input);
  const configured = isValidAutomaticCompactionThreshold(input.autoCompactAt, limits.contextWindow)
    ? input.autoCompactAt
    : undefined;
  const automaticTriggerAt =
    configured === undefined
      ? limits.providerInputLimit
      : Math.min(limits.providerInputLimit, configured);
  const budgets = resolveCompactionBudgets(automaticTriggerAt, input.keepRecentTokens);
  return {
    ...limits,
    ...budgets,
    automaticTriggerAt,
    summaryWindow: limits.providerInputLimit,
  };
}
