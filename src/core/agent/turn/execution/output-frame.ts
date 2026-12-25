import { types } from 'node:util';
import type { AssistantMessage, AssistantMessageEvent, Usage } from '@earendil-works/pi-ai';
import { OutputError } from './output';
import { validateToolArguments } from './value';
const terminal = new Set(['stop', 'length', 'toolUse', 'deferred', 'error', 'aborted']);
const kinds = new Set([
  'start',
  'text_start',
  'thinking_start',
  'toolcall_start',
  'text_delta',
  'thinking_delta',
  'toolcall_delta',
  'text_end',
  'thinking_end',
  'toolcall_end',
  'done',
  'error',
]);
function plain(value: unknown) {
  if (!value || typeof value !== 'object' || types.isProxy(value) || Array.isArray(value))
    throw new OutputError('invalid_frame');
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) throw new OutputError('invalid_frame');
  const keys = Reflect.ownKeys(value);
  if (keys.length > 128) throw new OutputError('invalid_frame');
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !('value' in descriptor)) throw new OutputError('invalid_frame');
  }
}
export function contentList(value: unknown, limit: number) {
  if (
    types.isProxy(value) ||
    !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype
  )
    throw new OutputError('invalid_content');
  if (value.length > limit) throw new OutputError('block_limit');
  for (let i = 0; i < value.length; i++) {
    const item = Object.getOwnPropertyDescriptor(value, i);
    if (!item || !('value' in item)) throw new OutputError('invalid_content');
    plain(item.value);
  }
}
export function stringField(value: unknown, max: number) {
  if (typeof value !== 'string') throw new OutputError('invalid_content');
  if (value.length > max) throw new OutputError('output_limit');
  return value;
}
export function optionalText(value: unknown, max: number) {
  return value === undefined ? undefined : stringField(value, max);
}
function tokens(value: number) {
  if (!Number.isSafeInteger(value) || value < 0) throw new OutputError('invalid_usage');
  return value;
}
function cost(value: number) {
  if (!Number.isFinite(value) || value < 0) throw new OutputError('invalid_usage');
  return value;
}
function usage(value: Usage): Usage {
  plain(value);
  plain(value.cost);
  const amounts = value.cost;
  if (amounts.totalFromProvider !== undefined && typeof amounts.totalFromProvider !== 'boolean')
    throw new OutputError('invalid_usage');
  return {
    input: tokens(value.input),
    output: tokens(value.output),
    cacheRead: tokens(value.cacheRead),
    cacheWrite: tokens(value.cacheWrite),
    totalTokens: tokens(value.totalTokens),
    ...(value.reasoning !== undefined && { reasoning: tokens(value.reasoning) }),
    ...(value.imageOutput !== undefined && { imageOutput: tokens(value.imageOutput) }),
    ...(value.cacheWrite1h !== undefined && { cacheWrite1h: tokens(value.cacheWrite1h) }),
    cost: {
      input: cost(amounts.input),
      output: cost(amounts.output),
      cacheRead: cost(amounts.cacheRead),
      cacheWrite: cost(amounts.cacheWrite),
      total: cost(amounts.total),
      ...(amounts.totalFromProvider !== undefined && {
        totalFromProvider: amounts.totalFromProvider,
      }),
    },
  };
}
function metadata<T>(value: T, limit: number) {
  const valid = validateToolArguments(
    { value },
    { depth: 32, bytes: limit, nodes: 16384, maxKeys: 4096 },
  );
  if (!valid.valid) throw new OutputError('invalid_metadata');
  return structuredClone(value);
}
export function envelope(input: AssistantMessage, final: boolean): AssistantMessage {
  plain(input);
  if (
    input.role !== 'assistant' ||
    !(terminal.has(input.stopReason) || (!final && input.stopReason === 'pending')) ||
    !Number.isFinite(input.timestamp) ||
    input.timestamp < 0
  )
    throw new OutputError('invalid_metadata');
  const result: AssistantMessage = {
    role: 'assistant',
    api: stringField(input.api, 2048),
    provider: stringField(input.provider, 2048),
    model: stringField(input.model, 2048),
    stopReason: input.stopReason,
    content: [],
    usage: usage(input.usage),
    timestamp: input.timestamp,
  };
  for (const key of [
    'responseModel',
    'responseId',
    'providerThinkingLevel',
    'rawStopReason',
    'errorMessage',
  ] as const) {
    const value = input[key];
    if (value !== undefined)
      result[key] = stringField(value, key === 'errorMessage' ? 1024 * 1024 : 8192);
  }
  if (input.thinkingLevel !== undefined) {
    stringField(input.thinkingLevel, 256);
    result.thinkingLevel = input.thinkingLevel;
  }
  if (input.durationMs !== undefined) {
    if (!Number.isFinite(input.durationMs) || input.durationMs < 0)
      throw new OutputError('invalid_metadata');
    result.durationMs = input.durationMs;
  }
  if (input.endTurn !== undefined) {
    if (typeof input.endTurn !== 'boolean') throw new OutputError('invalid_metadata');
    result.endTurn = input.endTurn;
  }
  if (input.diagnostics !== undefined) {
    if (!Array.isArray(input.diagnostics) || input.diagnostics.length > 128)
      throw new OutputError('invalid_metadata');
    result.diagnostics = metadata(input.diagnostics, 1024 * 1024);
  }
  if (input.deferred !== undefined) result.deferred = metadata(input.deferred, 256 * 1024);
  return result;
}
export function checkEvent(input: AssistantMessageEvent, maxBytes: number) {
  plain(input);
  if (!kinds.has(input.type)) throw new OutputError('invalid_frame');
  if (input.type === 'done') {
    if (!['stop', 'length', 'toolUse', 'deferred'].includes(input.reason))
      throw new OutputError('invalid_frame');
    return;
  }
  if (input.type === 'error') {
    if (input.reason !== 'error' && input.reason !== 'aborted')
      throw new OutputError('invalid_frame');
    return;
  }
  if (input.type === 'start') return;
  if (!Number.isSafeInteger(input.contentIndex) || input.contentIndex < 0)
    throw new OutputError('invalid_position');
  switch (input.type) {
    case 'text_delta':
    case 'thinking_delta':
    case 'toolcall_delta':
      stringField(input.delta, maxBytes);
      break;
    case 'text_end':
    case 'thinking_end':
      stringField(input.content, maxBytes);
      break;
    case 'toolcall_end':
      plain(input.toolCall);
      if (input.toolCall.type !== 'toolCall') throw new OutputError('invalid_frame');
      break;
  }
}
