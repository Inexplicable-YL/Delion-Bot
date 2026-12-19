import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { hasResultHistory, resultRef } from '../result-ref';
import { isMissingToolResult } from '../../session/repair';
import { shortLabel } from '../text-navigation';

type Estimate = (message: AgentMessage) => number;

interface Load {
  name: string;
  calls: number;
  callTokens: number;
  results: number;
  outputTokens: number;
  images: number;
  largest?: { tokens: number; ref: string };
}

function toolLoads(messages: readonly AgentMessage[], estimate: Estimate, filter?: string) {
  const loads = new Map<string, Load>();
  const lookup = (name: string) => {
    const existing = loads.get(name);
    if (existing) return existing;
    const load: Load = { name, calls: 0, callTokens: 0, results: 0, outputTokens: 0, images: 0 };
    loads.set(name, load);
    return load;
  };
  for (const message of messages) {
    if (message.role === 'assistant') {
      for (const block of message.content) {
        if (block.type !== 'toolCall' || (filter && block.name !== filter)) continue;
        const load = lookup(block.name);
        load.calls++;
        load.callTokens += estimate({ ...message, content: [block] });
      }
      continue;
    }
    if (message.role !== 'toolResult' || isMissingToolResult(message)) continue;
    if (filter && message.toolName !== filter) continue;
    const load = lookup(message.toolName);
    const tokens = estimate(message);
    load.results++;
    load.outputTokens += tokens;
    for (const block of message.content) if (block.type === 'image') load.images++;
    if (hasResultHistory(load.name) && tokens > (load.largest?.tokens ?? 0))
      load.largest = { tokens, ref: resultRef(message) };
  }
  return loads;
}

function totals(load: Load | undefined) {
  return {
    calls: load?.calls ?? 0,
    callTokens: load?.callTokens ?? 0,
    results: load?.results ?? 0,
    outputTokens: load?.outputTokens ?? 0,
    images: load?.images ?? 0,
  };
}

function recordedCosts(load: Load | undefined) {
  return load ? load.callTokens + load.outputTokens : 0;
}

export function toolReductions(
  history: readonly AgentMessage[],
  projected: readonly AgentMessage[],
  estimate: Estimate,
  filter?: string,
) {
  const original = toolLoads(history, estimate, filter);
  const current = toolLoads(projected, estimate, filter);
  const names = new Set([...original.keys(), ...current.keys()]);
  let before = 0;
  let after = 0;
  const rows = [];
  for (const name of names) {
    const source = original.get(name);
    const visible = current.get(name);
    const full = recordedCosts(source);
    const fitted = recordedCosts(visible);
    before += full;
    after += fitted;
    const reduction = full - fitted;
    rows.push({
      tool: shortLabel(name, 120),
      original: totals(source),
      projected: totals(visible),
      saved: reduction,
      ...(full && { percent: Math.round((reduction * 100) / full) }),
      ...(source?.largest && { largestOriginal: source.largest }),
      ...(visible?.largest && { largestVisible: visible.largest }),
    });
  }
  rows.sort((a, b) => b.saved - a.saved || b.projected.outputTokens - a.projected.outputTokens);
  return {
    rows,
    summary: {
      originalToolEstimate: before,
      projectedToolEstimate: after,
      toolSavings: before - after,
    },
  };
}
