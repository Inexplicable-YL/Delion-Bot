import type { RequestTraceEntry } from './request-trace';

export type PrefixChangeCause =
  'route' | 'tools' | 'system' | 'messages' | 'cache-policy' | 'cache-markers';

export interface RequestEfficiencySummary {
  rejected: number;
  rejectedPromptTokens: number;
  identicalRequests: number;
  identicalPromptTokens: number;
  prefixChanges: Partial<Record<PrefixChangeCause, number>>;
  routeSwitches: number;
  toolChanges: number;
  systemChanges: number;
  prefixReusePercent?: number;
  prefixTransitions?: number;
  cacheReadPercent?: number;
  costTotal?: number;
  averageRequestMs?: number;
  averageRejectedLatencyMs?: number;
}

export interface RequestEfficiency {
  summary: RequestEfficiencySummary;
  advice: string[];
}

function routeKey(entry: RequestTraceEntry) {
  return [entry.model.provider, entry.model.api, entry.model.model, entry.model.baseUrl ?? ''].join(
    '\0',
  );
}

function toolChanged(entry: RequestTraceEntry) {
  const diff = entry.diff;
  if (diff.area === 'tools') return true;
  const tools = diff.tools;
  return Boolean(
    tools && (tools.added.length > 0 || tools.removed.length > 0 || tools.changed.length > 0),
  );
}

function prefixCause(
  entry: RequestTraceEntry,
  toolsChanged: boolean,
): PrefixChangeCause | undefined {
  const { diff } = entry;
  if (diff.relation === 'route_change') return 'route';
  if (diff.cache === 'policy_change') return 'cache-policy';
  if (diff.cache === 'relocated') return 'cache-markers';
  if (toolsChanged) return 'tools';
  if (diff.system?.changed || diff.area === 'system') return 'system';
  if (diff.area === 'messages' || diff.relation === 'diverged') return 'messages';
  return undefined;
}

export function requestEfficiency(entries: readonly RequestTraceEntry[]): RequestEfficiency {
  const prefixChanges: Partial<Record<PrefixChangeCause, number>> = {};
  let rejected = 0;
  let rejectedPromptTokens = 0;
  let rejectedLatency = 0;
  let rejectedLatencySamples = 0;
  let identicalRequests = 0;
  let identicalPromptTokens = 0;
  let routeSwitches = 0;
  let toolChanges = 0;
  let systemChanges = 0;
  let promptTokens = 0;
  let cacheReadTokens = 0;
  let usageSamples = 0;
  let costTotal = 0;
  let costSamples = 0;
  let prefixSharedBytes = 0;
  let prefixBodyBytes = 0;
  let prefixTransitions = 0;
  let latencyTotal = 0;
  let latencySamples = 0;
  let previous: RequestTraceEntry | undefined;
  for (const entry of entries) {
    const toolsChanged = previous !== undefined && toolChanged(entry);
    const routeChange = previous !== undefined && routeKey(previous) !== routeKey(entry);
    if (routeChange) routeSwitches++;
    if (toolsChanged) toolChanges++;
    if (previous && (entry.diff.system?.changed || entry.diff.area === 'system')) systemChanges++;
    if (previous && entry.diff.relation === 'identical') {
      identicalRequests++;
      identicalPromptTokens += entry.usage?.promptTokens ?? 0;
    }
    if (previous) {
      const cause = prefixCause(entry, toolsChanged);
      if (cause) prefixChanges[cause] = (prefixChanges[cause] ?? 0) + 1;
      if (
        entry.diff.bodyBytesBefore !== undefined &&
        entry.diff.bodyBytesBefore > 0 &&
        entry.diff.sharedPrefixBytes !== undefined
      ) {
        prefixTransitions++;
        prefixBodyBytes += entry.diff.bodyBytesBefore;
        prefixSharedBytes += entry.diff.sharedPrefixBytes;
      }
    }
    if (entry.elapsedMs !== undefined && Number.isFinite(entry.elapsedMs)) {
      latencyTotal += entry.elapsedMs;
      latencySamples++;
      if (!entry.accepted) {
        rejectedLatency += entry.elapsedMs;
        rejectedLatencySamples++;
      }
    }
    if (!entry.accepted) {
      rejected++;
      rejectedPromptTokens += entry.usage?.promptTokens ?? 0;
    }
    if (entry.usage) {
      usageSamples++;
      promptTokens += entry.usage.promptTokens;
      cacheReadTokens += entry.usage.cacheRead;
      if (entry.usage.cost) {
        costTotal += entry.usage.cost.total;
        costSamples++;
      }
    }
    previous = entry;
  }
  const summary: RequestEfficiencySummary = {
    rejected,
    rejectedPromptTokens,
    identicalRequests,
    identicalPromptTokens,
    prefixChanges,
    routeSwitches,
    toolChanges,
    systemChanges,
    ...(prefixTransitions > 0 && {
      prefixReusePercent: Math.round((prefixSharedBytes * 100) / prefixBodyBytes),
      prefixTransitions,
    }),
    ...(usageSamples > 0 &&
      promptTokens > 0 && {
        cacheReadPercent: Math.round((cacheReadTokens * 100) / promptTokens),
      }),
    ...(costSamples > 0 && { costTotal: Math.round(costTotal * 1e6) / 1e6 }),
    ...(latencySamples > 0 && { averageRequestMs: Math.round(latencyTotal / latencySamples) }),
    ...(rejectedLatencySamples > 0 && {
      averageRejectedLatencyMs: Math.round(rejectedLatency / rejectedLatencySamples),
    }),
  };
  const advice: string[] = [];
  if (identicalRequests > 0)
    advice.push(
      `${identicalRequests} identical request payload${identicalRequests === 1 ? ' was' : 's were'} sent in a row.`,
    );
  if (rejected > 0)
    advice.push(
      rejectedPromptTokens > 0
        ? `${rejected} rejected request${rejected === 1 ? '' : 's'} consumed ${rejectedPromptTokens} prompt tokens.`
        : `${rejected} rejected request${rejected === 1 ? ' was' : 's were'} sent.`,
    );
  if (routeSwitches > 0)
    advice.push(
      `The model route changed ${routeSwitches} time${routeSwitches === 1 ? '' : 's'}; cache reads reset after a route change.`,
    );
  if (toolChanges > 0)
    advice.push(
      `Tool definitions changed ${toolChanges} time${toolChanges === 1 ? '' : 's'}; keep declarations and order stable to preserve prefix caching.`,
    );
  if (systemChanges > 0)
    advice.push(
      `The system prompt changed ${systemChanges} time${systemChanges === 1 ? '' : 's'}; move dynamic context into appended reminders to preserve cached prefixes.`,
    );
  if (summary.cacheReadPercent !== undefined && summary.cacheReadPercent === 0 && usageSamples >= 2)
    advice.push('Reported requests had no cache reads. Check prefix changes and cache markers.');
  if (
    summary.prefixReusePercent !== undefined &&
    prefixTransitions >= 2 &&
    summary.prefixReusePercent <= 50
  )
    advice.push(
      `Prefix reuse averaged ${summary.prefixReusePercent}% across ${prefixTransitions} transitions; keep tools, system and early messages stable.`,
    );
  return { summary, advice };
}
