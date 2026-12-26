import { it, expect, vi } from 'vitest';
import {
  createAssistantMessageEventStream,
  type Model,
  type AssistantMessage,
} from '@earendil-works/pi-ai';
const model: Model<'openai-completions'> = {
  id: 'm',
  name: 'm',
  provider: 'test',
  api: 'openai-completions',
  baseUrl: '',
  input: ['text', 'image'],
  reasoning: false,
  contextWindow: 8000,
  maxTokens: 4096,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};
const partial: AssistantMessage = {
  role: 'assistant',
  api: model.api,
  provider: model.provider,
  model: model.id,
  content: [],
  timestamp: 1,
  stopReason: 'pending',
  usage: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { ...model.cost, total: 0 },
  },
};

import { withLLMRetry } from '../../../../../src/core/agent/turn/provider/llm-retry';
import { withLLMStreamTimeouts } from '../../../../../src/core/agent/turn/provider/llm-stream-timeout';
import { transportFailure } from '../../../../../src/core/agent/turn/provider/transport-failure';
import { afterEach } from 'vitest';
const policy = {
  sessionId: 'test',
  turnId: 't',
  scope: 'memory' as const,
  policy: { maxRetries: 2, baseDelayMs: 1 },
};
const context = { messages: [] };
afterEach(() => vi.useRealTimers());
it('limits error traversal and keeps only retry headers without evaluating accessors', () => {
  const cause = {
    response: { statusCode: '429', headers: { authorization: 'secret', 'Retry-After': '3' } },
    get body() {
      throw Error('forbidden');
    },
    cause: { code: 'ECONNRESET' },
  };
  Object.assign(cause.cause, { cause });
  expect(transportFailure(cause)).toEqual({
    message: 'Network error: HTTP 429',
    response: { status: 429, headers: { 'retry-after': '3' } },
  });
});
it('charges connection time against the first event rather than restarting the clock', async () => {
  vi.useFakeTimers();
  const source = createAssistantMessageEventStream();
  const send = withLLMStreamTimeouts(
    async () => {
      await new Promise((resolve) => setTimeout(resolve, 80));
      return source;
    },
    { firstEventTimeoutMs: 100, idleTimeoutMs: 60 },
  );
  const output = await send(model, context);
  const result = output.result();
  await vi.advanceTimersByTimeAsync(101);
  expect(await result).toMatchObject({
    stopReason: 'error',
    errorMessage: expect.stringContaining('first event'),
  });
});
it('honors vetoes even on a thrown error when the adapter never delivered headers', async () => {
  const send = vi.fn(() => {
    throw Object.assign(new Error('connection reset'), {
      status: 503,
      headers: new Headers({ 'X-Should-Retry': 'false' }),
    });
  });
  const output = await withLLMRetry(send, policy)(model, context);
  expect((await output.result()).stopReason).toBe('error');
  expect(send).toHaveBeenCalledOnce();
});
it('retries an early transport error with a nested native code', async () => {
  let calls = 0;
  const output = await withLLMRetry(() => {
    if (!calls++) throw new Error('connection', { cause: { code: 'ECONNRESET' } });
    const source = createAssistantMessageEventStream();
    source.end({ ...partial, stopReason: 'stop' });
    return source;
  }, policy)(model, context);
  expect((await output.result()).stopReason).toBe('stop');
  expect(calls).toBe(2);
});
it('does not replay a committed start even if the final error lost its draft', async () => {
  const send = vi.fn(() => {
    const source = createAssistantMessageEventStream();
    source.push({
      type: 'start',
      partial: { ...partial, content: [{ type: 'text', text: 'draft' }] },
    });
    source.push({
      type: 'error',
      reason: 'error',
      error: { ...partial, stopReason: 'error', errorMessage: '503' },
    });
    return source;
  });
  const output = await withLLMRetry(send, policy)(model, context);
  await output.result();
  expect(send).toHaveBeenCalledOnce();
});
it('interrupts an uncooperative retry sleep at the total deadline', async () => {
  vi.useFakeTimers();
  const send = vi.fn(() => {
    throw new Error('503');
  });
  const sleep = vi.fn(() => new Promise<void>(() => {}));
  const output = await withLLMRetry(send, { ...policy, sleep })(model, context, { timeoutMs: 100 });
  await vi.advanceTimersByTimeAsync(120);
  expect(await output.result()).toMatchObject({
    stopReason: 'error',
    errorMessage: expect.stringContaining('timed out'),
  });
  expect(send).toHaveBeenCalledOnce();
  expect(sleep).toHaveBeenCalledOnce();
});
it('passes integral milliseconds to the physical adapter', async () => {
  let budget: number | undefined;
  const source = await withLLMRetry((_model, _context, options) => {
    budget = options?.timeoutMs;
    const out = createAssistantMessageEventStream();
    out.end({ ...partial, stopReason: 'stop' });
    return out;
  }, policy)(model, context, { timeoutMs: 1234.9 });
  await source.result();
  expect(Number.isInteger(budget)).toBe(true);
  expect(budget).toBeGreaterThan(0);
  expect(budget).toBeLessThanOrEqual(1234);
});

it('does not replay a native tool call before the adapter emits normalized text', async () => {
  let count = 0;
  const output = await withLLMRetry(async (active, _context, options) => {
    count++;
    await options?.onProviderStreamEvent?.(
      { choices: [{ delta: { tool_calls: [{ index: 0 }] } }] },
      active,
    );
    throw Error('503 Service unavailable');
  }, policy)(model, context);
  expect((await output.result()).stopReason).toBe('error');
  expect(count).toBe(1);
});
it('preserves a provider veto despite later headers on the same auxiliary call', async () => {
  let count = 0;
  const output = await withLLMRetry(async (active, _context, options) => {
    count++;
    await options?.onResponse?.({ status: 503, headers: { 'x-should-retry': 'false' } }, active);
    await options?.onResponse?.({ status: 503, headers: {} }, active);
    throw Error('503 Service unavailable');
  }, policy)(model, context);
  expect((await output.result()).stopReason).toBe('error');
  expect(count).toBe(1);
});
