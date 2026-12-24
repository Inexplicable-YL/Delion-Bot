import type { RequestTrace, RequestTraceEntry } from '../request-trace';
import type { RequestProfile } from '../request-profile';
import { requestEfficiency } from '../request-efficiency';
import { requestTrends } from './request-trends';

function shortList(values: readonly string[], limit = 8) {
  return values
    .slice(0, limit)
    .map((value) => (value.length > 96 ? value.slice(0, 93) + '...' : value));
}

function profileSummary(profile: RequestProfile) {
  const blockTypes: Record<string, number> = {};
  const toolNames = new Set<string>();
  for (const message of profile.messages) {
    for (const kind of message.blockTypes) blockTypes[kind] = (blockTypes[kind] ?? 0) + 1;
    for (const name of message.toolNames) toolNames.add(name);
  }
  return {
    messages: profile.messages.length,
    blocks: profile.messages.reduce((sum, message) => sum + message.blocks, 0),
    blockTypes,
    tools: profile.tools.length,
    toolNames: shortList([...toolNames].sort(), 12),
    declaredToolNames: shortList(
      profile.tools.map((tool) => tool.name),
      12,
    ),
    systemBlocks: profile.system.blocks.length,
    systemBytes: profile.system.bytes,
    bodyBytes: profile.bodyBytes,
    cacheMarkers: profile.cacheMarkers,
  };
}

function responseRow(entry: RequestTraceEntry) {
  const { response } = entry;
  if (!response) return undefined;
  return {
    outcome: response.outcome,
    stopReason: response.stopReason,
    blocks: response.blocks,
    textBytes: response.textBytes,
    thinkingBytes: response.thinkingBytes,
    toolCalls: response.toolCalls.slice(0, 12).map((call) => ({
      id: call.id,
      name: call.name,
      argumentBytes: call.argumentBytes,
      argumentDigest: call.argumentDigest,
      signed: call.signed,
    })),
    signed: response.signed,
    ...(response.errorBytes !== undefined && { errorBytes: response.errorBytes }),
  };
}

function traceRow(entry: RequestTraceEntry) {
  const { diff, profile, usage } = entry;
  return {
    index: entry.index,
    timestamp: entry.timestamp,
    ...(entry.elapsedMs !== undefined && { elapsedMs: entry.elapsedMs }),
    accepted: entry.accepted,
    provider: entry.model.provider,
    api: entry.model.api,
    model: entry.model.model,
    relation: diff.relation,
    ...(diff.area && { area: diff.area }),
    ...(diff.cache && { cache: diff.cache }),
    ...(diff.firstChangedMessage !== undefined && {
      firstChangedMessage: diff.firstChangedMessage,
    }),
    ...(diff.change && { change: diff.change }),
    sharedMessages: diff.sharedMessages,
    sharedBytes: diff.sharedBytes,
    ...(diff.sharedPrefixBytes !== undefined && {
      sharedPrefixBytes: diff.sharedPrefixBytes,
      sharedPrefixPercent: diff.sharedPrefixPercent ?? 0,
    }),
    previousMessages: diff.previousMessages,
    currentMessages: diff.currentMessages,
    ...(diff.bodyBytesBefore !== undefined && { bodyBytesBefore: diff.bodyBytesBefore }),
    bodyBytesAfter: diff.bodyBytesAfter,
    ...(diff.tools &&
      (diff.tools.added.length || diff.tools.removed.length || diff.tools.changed.length) && {
        tools: {
          added: shortList(diff.tools.added),
          removed: shortList(diff.tools.removed),
          changed: shortList(diff.tools.changed),
          before: diff.tools.before,
          after: diff.tools.after,
        },
      }),
    ...(diff.system?.changed && {
      system: {
        blockChanges: diff.system.blockChanges,
        before: diff.system.before,
        after: diff.system.after,
        bytesBefore: diff.system.bytesBefore,
        bytesAfter: diff.system.bytesAfter,
      },
    }),
    ...(diff.messages && diff.messages.firstChangedIndex !== undefined
      ? {
          messages: {
            firstChangedIndex: diff.messages.firstChangedIndex,
            firstChangedRole: diff.messages.firstChangedRole,
            firstChangedKinds: diff.messages.firstChangedKinds,
            firstChangedToolNames: shortList(diff.messages.firstChangedToolNames ?? []),
            previous: diff.messages.previous,
            current: diff.messages.current,
          },
        }
      : {}),
    ...(diff.cacheMarkers &&
      (diff.cacheMarkers.policyChanged || diff.cacheMarkers.relocated) && {
        cacheMarkers: diff.cacheMarkers,
      }),
    profile: profileSummary(profile),
    ...(entry.response && { response: responseRow(entry) }),
    ...(entry.responseDiff && { responseDiff: entry.responseDiff }),
    ...(usage && {
      usage: {
        promptTokens: usage.promptTokens,
        contextTokens: usage.contextTokens,
        input: usage.input,
        output: usage.output,
        cacheRead: usage.cacheRead,
        cacheWrite: usage.cacheWrite,
        invalid: usage.invalid,
        ...(usage.anomalies.length && { anomalies: usage.anomalies }),
        ...(usage.cost && { cost: usage.cost }),
      },
    }),
  };
}

export function requestReport(trace?: RequestTrace) {
  const entries = trace?.entries() ?? [];
  const rows = entries.map(traceRow).reverse();
  const relations: Record<string, number> = {};
  const cacheChanges: Record<string, number> = {};
  let accepted = 0;
  let rejected = 0;
  let promptTokens = 0;
  let inputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let outputTokens = 0;
  let usageSamples = 0;
  let invalidUsage = 0;
  let currentMessages = 0;
  let responseSamples = 0;
  let responseToolCalls = 0;
  const responseOutcomes: Record<string, number> = {};
  for (const entry of entries) {
    relations[entry.diff.relation] = (relations[entry.diff.relation] ?? 0) + 1;
    if (entry.diff.cache)
      cacheChanges[entry.diff.cache] = (cacheChanges[entry.diff.cache] ?? 0) + 1;
    if (entry.accepted) accepted++;
    else rejected++;
    currentMessages = entry.profile.messages.length;
    if (entry.response) {
      responseSamples++;
      responseOutcomes[entry.response.outcome] =
        (responseOutcomes[entry.response.outcome] ?? 0) + 1;
      responseToolCalls += entry.response.toolCalls.length;
    }
    if (!entry.usage) continue;
    usageSamples++;
    promptTokens += entry.usage.promptTokens;
    inputTokens += entry.usage.input;
    outputTokens += entry.usage.output;
    cacheReadTokens += entry.usage.cacheRead;
    cacheWriteTokens += entry.usage.cacheWrite;
    if (entry.usage.invalid) invalidUsage++;
  }
  const lastAccepted = entries.findLast((entry) => entry.accepted);
  const trends = requestTrends(entries);
  const efficiency = requestEfficiency(entries);
  return {
    rows,
    summary: {
      traceEntries: entries.length,
      ...(entries.length > 0 && {
        trends: {
          ...trends.summary,
          ...(trends.repeatedTools.length > 0 && { repeatedTools: trends.repeatedTools }),
        },
        efficiency: efficiency.summary,
        ...(efficiency.advice.length > 0 && { advice: efficiency.advice.join(' ') }),
      }),
      accepted,
      rejected,
      ...(entries.length > 0 && {
        relations,
        ...(Object.keys(cacheChanges).length > 0 && { cacheChanges }),
      }),
      ...(lastAccepted && { latestAcceptedIndex: lastAccepted.index }),
      ...(responseSamples > 0 && {
        responseSamples,
        responseOutcomes,
        responseToolCalls,
      }),
      ...(usageSamples > 0 && {
        usageSamples,
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        promptTokens,
        ...(promptTokens > 0 && {
          cacheReadPercent: Math.round((cacheReadTokens * 100) / promptTokens),
        }),
        ...(invalidUsage > 0 && { invalidUsage }),
      }),
      ...(entries.length > 0 && { currentMessages }),
    },
  };
}
