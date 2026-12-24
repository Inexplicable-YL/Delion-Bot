import { z } from 'zod';
import type { AssistantMessage } from '@earendil-works/pi-ai';

const recordSchema = z.record(z.string(), z.unknown());

export type UsageAnomaly =
  | 'missing'
  | 'non-finite'
  | 'negative'
  | 'total-mismatch'
  | 'reasoning-mismatch'
  | 'cache-split-mismatch'
  | 'cost-mismatch';

export interface NormalizedUsageCost {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
  totalFromProvider?: boolean;
  valid: boolean;
}

export interface NormalizedUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWrite1h?: number;
  reasoning?: number;
  imageOutput?: number;
  totalTokens?: number;
  promptTokens: number;
  contextTokens: number;
  valid: boolean;
  anomalies: readonly UsageAnomaly[];
  cost?: NormalizedUsageCost;
}

type FieldKey =
  | 'input'
  | 'output'
  | 'cacheRead'
  | 'cacheWrite'
  | 'cacheWrite1h'
  | 'reasoning'
  | 'imageOutput'
  | 'totalTokens';

const aliases: Record<FieldKey, readonly string[]> = {
  input: ['input', 'input_tokens', 'inputTokens'],
  output: ['output', 'output_tokens', 'outputTokens'],
  cacheRead: ['cacheRead', 'cache_read', 'cache_read_input_tokens', 'cacheReadTokens'],
  cacheWrite: ['cacheWrite', 'cache_write', 'cache_creation_input_tokens', 'cacheWriteTokens'],
  cacheWrite1h: ['cacheWrite1h', 'cache_creation_1h_input_tokens', 'cacheWrite1hTokens'],
  reasoning: ['reasoning', 'reasoning_tokens', 'reasoningTokens'],
  imageOutput: ['imageOutput', 'image_output_tokens', 'imageOutputTokens'],
  totalTokens: ['totalTokens', 'total_tokens', 'total'],
};

function presentValue(record: Record<string, unknown>, key: FieldKey) {
  for (const alias of aliases[key]) if (Object.hasOwn(record, alias)) return record[alias];
  return undefined;
}

function readAmount(
  record: Record<string, unknown>,
  key: FieldKey,
  anomalies: Set<UsageAnomaly>,
  required: boolean,
) {
  const value = presentValue(record, key);
  if (value === undefined) {
    if (required && !anomalies.has('missing')) anomalies.add('missing');
    return undefined;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    anomalies.add('non-finite');
    return undefined;
  }
  if (value < 0) {
    anomalies.add('negative');
    return undefined;
  }
  return value;
}

function readCost(value: unknown, anomalies: Set<UsageAnomaly>): NormalizedUsageCost | undefined {
  if (value === undefined) return undefined;
  const parsed = recordSchema.safeParse(value);
  if (!parsed.success) {
    anomalies.add('cost-mismatch');
    return undefined;
  }
  const record = parsed.data;
  const amount = (names: readonly string[]) => {
    for (const name of names) {
      if (!Object.hasOwn(record, name)) continue;
      const candidate = record[name];
      if (typeof candidate !== 'number' || !Number.isFinite(candidate) || candidate < 0) {
        anomalies.add('cost-mismatch');
        return undefined;
      }
      return candidate;
    }
    return undefined;
  };
  const input = amount(['input']) ?? 0;
  const output = amount(['output']) ?? 0;
  const cacheRead = amount(['cacheRead', 'cache_read']) ?? 0;
  const cacheWrite = amount(['cacheWrite', 'cache_write']) ?? 0;
  const total = amount(['total']) ?? input + output + cacheRead + cacheWrite;
  const totalFromProvider =
    typeof record.totalFromProvider === 'boolean' ? record.totalFromProvider : undefined;
  const valid = anomalies.size === 0;
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    total,
    ...(totalFromProvider !== undefined && { totalFromProvider }),
    valid,
  };
}

function nearlyEqual(left: number, right: number) {
  const tolerance = Math.max(2, Math.max(Math.abs(left), Math.abs(right)) * 0.02);
  return Math.abs(left - right) <= tolerance;
}

export function normalizeUsage(value: unknown): NormalizedUsage | undefined {
  const parsed = recordSchema.safeParse(value);
  if (!parsed.success) return undefined;
  const record = parsed.data;
  if (
    presentValue(record, 'input') === undefined &&
    presentValue(record, 'output') === undefined &&
    presentValue(record, 'cacheRead') === undefined &&
    presentValue(record, 'cacheWrite') === undefined &&
    presentValue(record, 'totalTokens') === undefined
  )
    return undefined;
  const anomalies = new Set<UsageAnomaly>();
  const input = readAmount(record, 'input', anomalies, false) ?? 0;
  const output = readAmount(record, 'output', anomalies, false) ?? 0;
  const cacheRead = readAmount(record, 'cacheRead', anomalies, false) ?? 0;
  const cacheWrite = readAmount(record, 'cacheWrite', anomalies, false) ?? 0;
  const cacheWrite1h = readAmount(record, 'cacheWrite1h', anomalies, false);
  const reasoning = readAmount(record, 'reasoning', anomalies, false);
  const imageOutput = readAmount(record, 'imageOutput', anomalies, false);
  const totalTokens = readAmount(record, 'totalTokens', anomalies, false);
  const promptTokens = input + cacheRead + cacheWrite;
  const contextTokens = promptTokens + output;
  if (totalTokens !== undefined && !nearlyEqual(totalTokens, contextTokens))
    anomalies.add('total-mismatch');
  if (reasoning !== undefined && reasoning > output) anomalies.add('reasoning-mismatch');
  if (imageOutput !== undefined && imageOutput > output) anomalies.add('reasoning-mismatch');
  if (cacheWrite1h !== undefined && cacheWrite1h > cacheWrite)
    anomalies.add('cache-split-mismatch');
  const cost = readCost(record.cost, anomalies);
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    ...(cacheWrite1h !== undefined && { cacheWrite1h }),
    ...(reasoning !== undefined && { reasoning }),
    ...(imageOutput !== undefined && { imageOutput }),
    ...(totalTokens !== undefined && { totalTokens }),
    promptTokens,
    contextTokens,
    valid: anomalies.size === 0,
    anomalies: [...anomalies],
    ...(cost !== undefined && { cost }),
  };
}

export function messageUsage(message: AssistantMessage) {
  return normalizeUsage(message.usage);
}
