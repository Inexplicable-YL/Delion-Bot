import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { observedCache, cacheComparison } from '../../stream/cache-observations';
import { shortLabel } from '../text-navigation';
import { userTurn } from '../journal/operations';
import { isSteeringBoundary } from '../../stream/stream-steering';

type Measurement = NonNullable<ReturnType<typeof observedCache>>;
type Boundary = 'start' | 'branch' | 'compaction' | 'edit' | 'model' | 'unmeasured';

interface Previous {
  measurement: Measurement;
  provider: string;
  model: string;
  api: string;
  turn?: string;
}

function usageChange(prior: Previous, current: Measurement) {
  const comparison = cacheComparison(prior.measurement, current);
  if (!comparison || !('readChange' in comparison)) return;
  return {
    promptDelta: comparison.promptDelta,
    readDelta: comparison.readDelta,
    change: comparison.readChange,
  };
}

export function reportedCache(branch: readonly SessionEntry[]) {
  const removed = new Set<string>();
  for (const entry of branch) if (entry.type === 'context_edit') removed.add(entry.targetId);
  const rows = [];
  let previous: Previous | undefined;
  let boundary: Boundary | undefined = 'start';
  let turn: string | undefined;
  let unmeasured = 0;
  let prompt = 0;
  let read = 0;
  let written = 0;
  let comparisons = 0;
  let dropsToZero = 0;
  for (const entry of branch) {
    if (
      entry.type === 'branch_summary' ||
      entry.type === 'compaction' ||
      entry.type === 'context_edit' ||
      removed.has(entry.id)
    ) {
      boundary =
        entry.type === 'branch_summary'
          ? 'branch'
          : entry.type === 'compaction'
            ? 'compaction'
            : 'edit';
      previous = undefined;
      turn = undefined;
      continue;
    }
    if (entry.type !== 'message') continue;
    const { message } = entry;
    if (message.role === 'user') {
      turn = userTurn(message);
      continue;
    }
    if (message.role !== 'assistant' || isSteeringBoundary(message)) continue;
    const { provider, model, api, stopReason, timestamp } = message;
    const measurement = observedCache(message.usage);
    if (!measurement || stopReason === 'error' || stopReason === 'aborted') {
      previous = undefined;
      boundary = 'unmeasured';
      unmeasured++;
      continue;
    }
    if (
      previous &&
      (previous.provider !== provider || previous.model !== model || previous.api !== api)
    ) {
      previous = undefined;
      boundary = 'model';
    }
    const delta = previous && usageChange(previous, measurement);
    if (delta) {
      comparisons++;
      if (delta.change === 'dropped_to_zero') dropsToZero++;
    }
    prompt += measurement.total;
    read += measurement.read;
    written += measurement.written;
    rows.push({
      timestamp,
      ...(turn && { turnId: shortLabel(turn, 128) }),
      provider: shortLabel(provider, 80),
      model: shortLabel(model, 128),
      prompt: measurement.total,
      read: measurement.read,
      written: measurement.written,
      uncachedInput: measurement.total - measurement.read - measurement.written,
      readPercent: Math.round((measurement.read * 100) / measurement.total),
      ...(boundary && { boundary }),
      ...(previous?.turn && turn && { sameTurn: turn === previous.turn }),
      ...delta,
    });
    previous = { measurement, provider, model, api, turn };
    boundary = undefined;
  }
  return {
    summary: {
      measured: rows.length,
      unmeasured,
      prompt,
      read,
      written,
      ...(prompt > 0 && { readPercent: Math.round((read * 100) / prompt) }),
      comparisons,
      dropsToZero,
    },
    rows: rows.reverse(),
  };
}
