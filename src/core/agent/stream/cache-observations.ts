import type { AssistantMessage } from '@earendil-works/pi-ai';

export type InputUsage = Pick<AssistantMessage['usage'], 'input' | 'cacheRead' | 'cacheWrite'> & {
  output?: number;
};

export function observedCache(usage?: InputUsage) {
  if (!usage) return;
  const { input, cacheRead, cacheWrite } = usage;
  const total = input + cacheRead + cacheWrite;
  if (!Number.isSafeInteger(total) || total <= 0 || input < 0 || cacheRead < 0 || cacheWrite < 0)
    return;
  return { total, read: cacheRead, written: cacheWrite };
}

type Observation = ReturnType<typeof observedCache>;

export function cacheComparison(previous: Observation, current: Observation) {
  if (!current) return;
  const sample = {
    promptTokens: current.total,
    readFraction: current.read / current.total,
  };
  if (!previous) return sample;
  const change = current.read - previous.read;
  return {
    ...sample,
    previousPromptTokens: previous.total,
    previousReadTokens: previous.read,
    previousWriteTokens: previous.written,
    readDelta: change,
    promptDelta: current.total - previous.total,
    readChange:
      change === 0
        ? 'unchanged'
        : current.read === 0
          ? 'dropped_to_zero'
          : change < 0
            ? 'decreased'
            : 'increased',
  };
}
