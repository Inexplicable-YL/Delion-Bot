import type { Model } from '@earendil-works/pi-ai';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { normalizeUsage } from './usage-normalize';

export interface ModelCostRates {
  id?: string;
  provider?: string;
  cost: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
  };
}

function roundCost(value: number) {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function roundToken(value: number) {
  return Math.round(value);
}

function estimateCost(
  usage: NonNullable<ReturnType<typeof normalizeUsage>>,
  model: ModelCostRates | undefined,
  message: { provider?: string; model?: string },
) {
  if (usage.cost && usage.cost.total > 0)
    return {
      input: usage.cost.input,
      output: usage.cost.output,
      cacheRead: usage.cost.cacheRead,
      cacheWrite: usage.cost.cacheWrite,
      total: usage.cost.total,
      source: usage.cost.totalFromProvider ? ('provider' as const) : ('reported' as const),
    };
  if (!model?.cost) return undefined;
  if (model.provider && message.provider && model.provider !== message.provider) return undefined;
  if (model.id && message.model && model.id !== message.model) return undefined;
  const rates = model.cost;
  const longWrite = Math.min(usage.cacheWrite1h ?? 0, usage.cacheWrite);
  const shortWrite = usage.cacheWrite - longWrite;
  const input = (rates.input * usage.input) / 1_000_000;
  const output = (rates.output * usage.output) / 1_000_000;
  const cacheRead = (rates.cacheRead * usage.cacheRead) / 1_000_000;
  const cacheWrite = (rates.cacheWrite * shortWrite + rates.input * 2 * longWrite) / 1_000_000;
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    total: input + output + cacheRead + cacheWrite,
    source: 'catalog' as const,
  };
}

export function costReport(
  branch: readonly SessionEntry[],
  options: { model?: ModelCostRates | Model<string>; window?: number } = {},
) {
  const rows: {
    position: number;
    kind?: 'compaction' | 'branch_summary';
    turn: number;
    timestamp: number;
    provider?: string;
    model?: string;
    prompt: number;
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    cachedPercent: number;
    cost: {
      input: number;
      output: number;
      cacheRead: number;
      cacheWrite: number;
      total: number;
      source: string;
    };
    cacheSavings?: number;
  }[] = [];
  let turn = 0;
  let requests = 0;
  let totalInput = 0;
  let totalOutput = 0;
  let totalCacheRead = 0;
  let totalCacheWrite = 0;
  let totalCost = 0;
  let cacheSavings = 0;
  let pricedRequests = 0;
  let unpricedRequests = 0;
  let peakCost = 0;
  let peakTurn: number | undefined;
  const byModel = new Map<
    string,
    {
      provider?: string;
      model: string;
      requests: number;
      tokens: number;
      cost: number;
      cacheSavings: number;
    }
  >();
  for (const [position, entry] of branch.entries()) {
    const message = entry.type === 'message' ? entry.message : undefined;
    if (message?.role === 'user') {
      turn++;
      continue;
    }
    const reply = message?.role === 'assistant' ? message : undefined;
    const summary =
      entry.type === 'compaction' || entry.type === 'branch_summary' ? entry : undefined;
    const usage = normalizeUsage((reply ?? summary)?.usage);
    if (!usage || usage.promptTokens <= 0) continue;
    requests++;
    totalInput += usage.input;
    totalOutput += usage.output;
    totalCacheRead += usage.cacheRead;
    totalCacheWrite += usage.cacheWrite;
    const cost = estimateCost(usage, reply && options.model, reply ?? {});
    const modelCost = options.model?.cost;
    let savings: number | undefined;
    if (
      reply &&
      modelCost &&
      options.model &&
      (!options.model.provider || options.model.provider === reply.provider) &&
      (!options.model.id || options.model.id === reply.model)
    )
      savings = (usage.cacheRead * (modelCost.input - modelCost.cacheRead)) / 1_000_000;
    if (savings !== undefined) cacheSavings += savings;
    if (cost) {
      pricedRequests++;
      totalCost += cost.total;
      if (cost.total > peakCost) {
        peakCost = cost.total;
        peakTurn = turn;
      }
      const key = `${reply?.provider ?? ''}\0${reply?.model ?? ''}`;
      const totals = byModel.get(key) ?? {
        provider: reply?.provider,
        model: reply?.model ?? 'unknown',
        requests: 0,
        tokens: 0,
        cost: 0,
        cacheSavings: 0,
      };
      totals.requests++;
      totals.tokens += usage.promptTokens + usage.output;
      totals.cost += cost.total;
      totals.cacheSavings += savings ?? 0;
      byModel.set(key, totals);
    } else unpricedRequests++;
    rows.push({
      position,
      ...(summary && { kind: summary.type }),
      turn,
      timestamp: reply?.timestamp ?? Date.parse(entry.timestamp),
      provider: reply?.provider,
      model: reply?.model,
      prompt: usage.promptTokens,
      input: usage.input,
      output: usage.output,
      cacheRead: usage.cacheRead,
      cacheWrite: usage.cacheWrite,
      cachedPercent: Math.round((usage.cacheRead * 100) / usage.promptTokens),
      cost: cost
        ? {
            input: roundCost(cost.input),
            output: roundCost(cost.output),
            cacheRead: roundCost(cost.cacheRead),
            cacheWrite: roundCost(cost.cacheWrite),
            total: roundCost(cost.total),
            source: cost.source,
          }
        : { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, source: 'unpriced' },
      ...(savings !== undefined && { cacheSavings: roundCost(savings) }),
    });
  }
  const promptTokens = totalInput + totalCacheRead + totalCacheWrite;
  const turns = turn;
  return {
    rows: rows.reverse(),
    summary: {
      requests,
      pricedRequests,
      unpricedRequests,
      ...(turns > 0 && { turns }),
      input: roundToken(totalInput),
      output: roundToken(totalOutput),
      cacheRead: roundToken(totalCacheRead),
      cacheWrite: roundToken(totalCacheWrite),
      ...(promptTokens > 0 && {
        cachedPercent: Math.round(((totalCacheRead + totalCacheWrite) * 100) / promptTokens),
      }),
      ...(pricedRequests > 0 && {
        cost: {
          input: roundCost(rows.reduce((sum, row) => sum + row.cost.input, 0)),
          output: roundCost(rows.reduce((sum, row) => sum + row.cost.output, 0)),
          cacheRead: roundCost(rows.reduce((sum, row) => sum + row.cost.cacheRead, 0)),
          cacheWrite: roundCost(rows.reduce((sum, row) => sum + row.cost.cacheWrite, 0)),
          total: roundCost(totalCost),
        },
        ...(cacheSavings > 0 && { cacheSavings: roundCost(cacheSavings) }),
        ...(peakCost > 0 && {
          peakRequestCost: roundCost(peakCost),
          ...(peakTurn !== undefined && { peakTurn }),
        }),
        averageRequestCost: roundCost(totalCost / pricedRequests),
      }),
      models: [...byModel.values()]
        .map((entry) => ({
          ...entry,
          tokens: roundToken(entry.tokens),
          cost: roundCost(entry.cost),
          cacheSavings: roundCost(entry.cacheSavings),
        }))
        .sort((left, right) => right.cost - left.cost || right.tokens - left.tokens),
    },
  };
}
