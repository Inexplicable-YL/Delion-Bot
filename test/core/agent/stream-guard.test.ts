import { afterEach, expect, it, vi } from 'vitest';
import {
  createAssistantMessageEventStream,
  normalizeContext,
  type AssistantMessage,
  type Model,
} from '@earendil-works/pi-ai';
import { guardStream } from '../../../src/core/agent/stream-guard';
import { requestMedia } from '../../../src/core/agent/request-media';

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
const context = normalizeContext({
  messages: ['old', 'new'].map((data) => ({
    role: 'user',
    timestamp: 1,
    content: [{ type: 'image', mimeType: 'image/png', data }],
  })),
});
afterEach(() => {
  vi.useRealTimers();
});

it.each([true, false])(
  'ends silent streams and cancels the provider (started=%s)',
  async (started) => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const run = guardStream((_model, _context, options) => {
      signal = options?.signal;
      const stream = createAssistantMessageEventStream();
      if (started) stream.push({ type: 'start', partial });
      return stream;
    }, vi.fn());
    const result = await run(model, context);
    await vi.advanceTimersByTimeAsync(300000);
    expect(signal?.aborted).toBe(!started);
    if (started) await vi.advanceTimersByTimeAsync(3300000);
    expect(signal?.aborted).toBe(true);
    expect((await result.result()).stopReason).toBe('error');
  },
);

it.each(['text_delta', 'thinking_delta'] as const)('stops a looping %s', async (type) => {
  const run = guardStream(() => {
    const stream = createAssistantMessageEventStream();
    stream.push({ type: 'start', partial });
    for (let i = 0; i < 20; i++)
      stream.push({
        type,
        partial,
        contentIndex: 0,
        delta: '这里是一段反复出现的文本。'.repeat(3),
      });
    return stream;
  }, vi.fn());
  expect((await (await run(model, context)).result()).stopReason).toBe('error');
});

it('keeps recent images within budget and retries a 413 once on a smaller request copy', async () => {
  const original = structuredClone(context.messages);
  const limited = await requestMedia(
    context.messages,
    { ...model, inputLimits: { images: { maxPerRequest: 1 } } },
    vi.fn(),
    new AbortController().signal,
  );
  expect(limited.count).toBe(1);
  expect(limited.messages[1]).toEqual(original[1]);
  const counts: number[] = [];
  const run = guardStream(
    (_model, request) => {
      counts.push(
        request.messages.filter(
          (m) =>
            m.role === 'user' &&
            typeof m.content !== 'string' &&
            m.content.some((b) => b.type === 'image'),
        ).length,
      );
      const stream = createAssistantMessageEventStream();
      stream.push({
        type: 'error',
        reason: 'error',
        error: { ...partial, stopReason: 'error', errorMessage: '413' },
      });
      return stream;
    },
    async () => null,
  );
  expect((await (await run(model, context)).result()).stopReason).toBe('error');
  expect(counts).toEqual([2, 0]);
  expect(context.messages).toEqual(original);
});
