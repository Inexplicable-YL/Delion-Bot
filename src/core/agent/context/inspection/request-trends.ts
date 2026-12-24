import type { RequestTraceEntry } from '../request-trace';
import type { RequestProfile } from '../request-profile';

export interface RepeatedToolCall {
  name: string;
  count: number;
  argumentDigest: string;
}

export interface RequestTrends {
  summary: {
    latencySamples: number;
    averageLatencyMs?: number;
    maxLatencyMs?: number;
    firstBodyBytes?: number;
    latestBodyBytes?: number;
    bodyGrowthBytes?: number;
    bodyGrowthPercent?: number;
    accepted?: number;
    rejected?: number;
    identicalPayloads: number;
    averageSharedPercent?: number;
    latestSharedMessages?: number;
    responseChanges: number;
    responseTools: number;
  };
  repeatedTools: RepeatedToolCall[];
}

function profileSignature(profile: RequestProfile) {
  return JSON.stringify([
    profile.route,
    profile.toolsDigest,
    profile.system.digest,
    profile.messages.map((message) => message.digest),
    profile.cachePolicy,
    profile.cachePositions,
  ]);
}

function rounded(value: number) {
  return Math.round(value * 10) / 10;
}

export function requestTrends(entries: readonly RequestTraceEntry[]): RequestTrends {
  if (!entries.length) return { summary: emptySummary(), repeatedTools: [] };
  const latencies = entries
    .map((entry) => entry.elapsedMs)
    .filter(
      (value): value is number => value !== undefined && Number.isFinite(value) && value >= 0,
    );
  const signatures = new Map<string, number>();
  const tools = new Map<string, RepeatedToolCall>();
  const shared: number[] = [];
  let responseChanges = 0;
  let responseTools = 0;
  for (const entry of entries) {
    const signature = profileSignature(entry.profile);
    signatures.set(signature, (signatures.get(signature) ?? 0) + 1);
    if (entry.diff.previousMessages > 0)
      shared.push(Math.min(1, entry.diff.sharedMessages / entry.diff.previousMessages) * 100);
    if (entry.responseDiff?.changed) responseChanges++;
    for (const call of entry.response?.toolCalls ?? []) {
      responseTools++;
      const key = call.name + '\0' + call.argumentDigest;
      const existing = tools.get(key);
      if (existing) existing.count++;
      else tools.set(key, { name: call.name, argumentDigest: call.argumentDigest, count: 1 });
    }
  }
  const first = entries[0]!.profile.bodyBytes;
  const latest = entries.at(-1)!.profile.bodyBytes;
  const growth = latest - first;
  const repeatedTools = [...tools.values()]
    .filter((tool) => tool.count > 1)
    .sort((left, right) => right.count - left.count || left.name.localeCompare(right.name))
    .slice(0, 12);
  const accepted = entries.filter((entry) => entry.accepted).length;
  const latestShared = entries.findLast((entry) => entry.diff.previousMessages > 0)?.diff;
  const summary: RequestTrends['summary'] = {
    latencySamples: latencies.length,
    ...(latencies.length > 0 && {
      averageLatencyMs: Math.round(
        latencies.reduce((sum, value) => sum + value, 0) / latencies.length,
      ),
      maxLatencyMs: Math.max(...latencies),
    }),
    firstBodyBytes: first,
    latestBodyBytes: latest,
    bodyGrowthBytes: growth,
    ...(first > 0 && { bodyGrowthPercent: rounded((growth * 100) / first) }),
    accepted,
    rejected: entries.length - accepted,
    identicalPayloads: [...signatures.values()].filter((count) => count > 1).length,
    ...(shared.length > 0 && {
      averageSharedPercent: Math.round(
        shared.reduce((sum, value) => sum + value, 0) / shared.length,
      ),
    }),
    ...(latestShared && { latestSharedMessages: latestShared.sharedMessages }),
    responseChanges,
    responseTools,
  };
  return { summary, repeatedTools };
}

function emptySummary(): RequestTrends['summary'] {
  return {
    latencySamples: 0,
    accepted: 0,
    rejected: 0,
    identicalPayloads: 0,
    responseChanges: 0,
    responseTools: 0,
  };
}
