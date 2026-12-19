import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { userTurn } from './operations';
import { shortLabel } from '../text-navigation';

interface UsageGroup {
  id: string;
  timestamp: number;
  turn?: string;
  provider: string;
  model: string;
  requests: number;
  measured: number;
  errors: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  peakInput: number;
  latestInput?: number;
  firstInput?: number;
  toolCalls: number;
  results: number;
  resultBytes: number;
  images: number;
}

export function turnUsage(branch: readonly SessionEntry[]) {
  const groups: UsageGroup[] = [];
  const edited = new Set(
    branch.flatMap((entry) => (entry.type === 'context_edit' ? [entry.targetId] : [])),
  );
  let active: UsageGroup | undefined;
  let turn: string | undefined;
  for (const entry of branch) {
    if (entry.type === 'branch_summary' || entry.type === 'context_edit' || edited.has(entry.id)) {
      turn = undefined;
      active = undefined;
      continue;
    }
    if (entry.type === 'compaction') {
      active = undefined;
      continue;
    }
    if (entry.type !== 'message') continue;
    const message = entry.message;
    if (message.role === 'user') {
      const next = userTurn(message);
      if (!next || next !== turn) active = undefined;
      turn = next;
      continue;
    }
    if (message.role === 'toolResult' && active) {
      active.results++;
      for (const block of message.content) {
        if (block.type === 'text') active.resultBytes += Buffer.byteLength(block.text);
        if (block.type === 'image') active.images++;
      }
    }
    if (message.role !== 'assistant') continue;
    if (!active || active.provider !== message.provider || active.model !== message.model) {
      active = {
        id: entry.id,
        timestamp: message.timestamp,
        turn,
        provider: message.provider,
        model: message.model,
        requests: 0,
        measured: 0,
        errors: 0,
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        peakInput: 0,
        toolCalls: 0,
        results: 0,
        resultBytes: 0,
        images: 0,
      };
      groups.push(active);
    }
    active.requests++;
    if (message.stopReason === 'aborted' || message.stopReason === 'error') active.errors++;
    for (const block of message.content) if (block.type === 'toolCall') active.toolCalls++;
    const { input, output, cacheRead, cacheWrite } = message.usage;
    const total = input + cacheRead + cacheWrite;
    if (!Number.isSafeInteger(total) || total <= 0 || !Number.isSafeInteger(output) || output < 0)
      continue;
    active.measured++;
    active.input += input;
    active.output += output;
    active.cacheRead += cacheRead;
    active.cacheWrite += cacheWrite;
    active.peakInput = Math.max(total, active.peakInput);
    active.latestInput = total;
    active.firstInput ??= total;
  }
  return groups;
}

export function usageRow(group: UsageGroup) {
  const {
    provider,
    model,
    requests,
    measured,
    errors,
    input,
    output,
    cacheRead,
    cacheWrite,
    peakInput,
    latestInput,
    firstInput,
    toolCalls,
    results,
    resultBytes,
    images,
  } = group;
  const prompt = input + cacheRead + cacheWrite;
  return {
    provider: shortLabel(provider, 80),
    model: shortLabel(model, 120),
    requests,
    measured,
    errors,
    ...(measured && {
      prompt,
      output,
      cacheRead,
      cacheWrite,
      cachedPercent: Math.round((cacheRead * 100) / prompt),
      peakInput,
      ...(latestInput !== undefined &&
        firstInput !== undefined && {
          inputGrowth: latestInput - firstInput,
        }),
    }),
    toolCalls,
    results,
    resultBytes,
    images,
  };
}
