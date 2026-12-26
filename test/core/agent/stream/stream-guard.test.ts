import { channel } from 'node:diagnostics_channel';
import { afterEach, expect, it, vi } from 'vitest';
import {
  createAssistantMessageEventStream,
  validateToolArguments,
  normalizeContext,
  type AssistantMessage,
  type Model,
} from '@earendil-works/pi-ai';
import { isRetryableAssistantError } from '@earendil-works/pi-ai/utils/retry';
import { ReplyLoopGuard } from '../../../../src/core/agent/stream/reply-loop-guard';
import { roundedIntegerPath } from '../../../../src/core/agent/stream/tool-argument-stream';
import { guardStream } from '../../../../src/core/agent/stream/stream-guard';
import { modelInputMessages } from '../../../../src/core/agent/session/message-input';
import { requestMedia } from '../../../../src/core/agent/stream/request-media';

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
  vi.unstubAllEnvs();
});

it('repairs OpenAI transcripts through onPayload without diagnostics scope', async () => {
  const calls = ['a', 'b'].map((id) => ({
    id,
    type: 'function',
    function: { name: 'read', arguments: '{}' },
  }));
  const assistant = { role: 'assistant', tool_calls: calls };
  const userMessage = { role: 'user', content: 'next' };
  const results = calls.map(({ id }) => ({
    role: 'tool',
    tool_call_id: id,
    name: 'read',
    content: 'value',
  }));
  const payload = { messages: [assistant, userMessage, results[1], results[0]] };
  let replacement: unknown;
  const run = guardStream(async (active, _context, options) => {
    replacement = await options?.onPayload?.(payload, active);
    const source = createAssistantMessageEventStream();
    source.push({
      type: 'done',
      reason: 'stop',
      message: {
        ...partial,
        api: active.api,
        provider: active.provider,
        model: active.id,
        stopReason: 'stop',
      },
    });
    return source;
  }, vi.fn());
  const output = await run(model, context);
  expect((await output.result()).stopReason).toBe('stop');
  expect(replacement).toEqual({ messages: [assistant, results[1], results[0], userMessage] });
});

it('bounds the entire request even when the provider keeps sending events', async () => {
  vi.useFakeTimers();
  vi.stubEnv('NISYRO_LLM_REQUEST_TIMEOUT_MS', '1200000');
  const source = createAssistantMessageEventStream();
  let signal: AbortSignal | undefined;
  const output = await guardStream((_model, _context, options) => {
    signal = options?.signal;
    return source;
  }, vi.fn())(model, context);
  for (let minute = 0; minute < 20; minute++) {
    source.push({ type: 'text_delta', partial, contentIndex: 0, delta: String(minute) });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(signal?.aborted).toBe(minute === 19);
  }
  expect(isRetryableAssistantError(await output.result())).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

it.each([true, false])(
  'gives a stalled stream a chance to recover after resume (recovers=%s)',
  async (recovers) => {
    vi.useFakeTimers();
    const source = createAssistantMessageEventStream();
    const output = await guardStream(() => source, vi.fn())(model, context);
    source.push({ type: 'start', partial });
    await vi.advanceTimersByTimeAsync(5000);
    vi.setSystemTime(Date.now() + 90_000);
    await vi.advanceTimersByTimeAsync(10_000);
    if (recovers) source.push({ type: 'text_delta', partial, contentIndex: 0, delta: 'ok' });
    await vi.advanceTimersByTimeAsync(30_000);
    source.push({ type: 'done', reason: 'stop', message: { ...partial, stopReason: 'stop' } });
    expect((await output.result()).stopReason).toBe(recovers ? 'stop' : 'error');
  },
);

it.each(['cancel', 'idle'])('preserves streamed text and usage on %s', async (reason) => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const source = createAssistantMessageEventStream();
  const run = guardStream(() => source, vi.fn());
  const output = await run(model, context, { signal: controller.signal });
  const message: AssistantMessage = {
    ...partial,
    content: [{ type: 'text', text: 'partial answer' }],
    usage: { ...partial.usage, input: 32 },
  };
  source.push({ type: 'start', partial });
  source.push({ type: 'text_delta', partial: message, contentIndex: 0, delta: 'partial answer' });
  await vi.advanceTimersByTimeAsync(1);
  if (reason === 'cancel') controller.abort();
  else await vi.advanceTimersByTimeAsync(3600000);
  const result = await output.result();
  message.content.length = 0;
  expect(result).toMatchObject({
    content: [{ type: 'text', text: 'partial answer' }],
    usage: { input: 32 },
    stopReason: reason === 'cancel' ? 'aborted' : 'error',
  });
});

it('stops a reply that says the same line again in another case', async () => {
  const run = guardStream(() => {
    const stream = createAssistantMessageEventStream();
    stream.push({ type: 'start', partial });
    for (let index = 0; index < 300; index++) {
      let bits = 0;
      for (let value = index; value; value >>>= 1) bits += value & 1;
      stream.push({
        type: 'text_delta',
        partial,
        contentIndex: 0,
        delta: `${['Let me write it.', 'let me write it.', 'LET ME WRITE IT.'][bits % 3]} `,
      });
    }
    return stream;
  }, vi.fn());
  const result = await (await run(model, context)).result();
  expect(result.stopReason).toBe('error');
  expect(result.errorMessage).toMatch(/stuck in a loop/);
});

it('stops a reasoning channel that repeats a few words without a break', () => {
  const guard = new ReplyLoopGuard();
  const delta = (text: string) =>
    ({ type: 'thinking_delta', contentIndex: 0, delta: text, partial }) as const;
  expect(guard.feed(delta('mcp '.repeat(3200)))).toMatchObject({
    kind: 'runOn',
    reasoning: true,
  });
});

it('keeps a long reply whose lines all differ', () => {
  const guard = new ReplyLoopGuard();
  const delta = (text: string) =>
    ({ type: 'text_delta', contentIndex: 0, delta: text, partial }) as const;
  for (let index = 0; index < 300; index++)
    expect(guard.feed(delta(`Answer ${index} covers another point. `))).toBeUndefined();
});

it.each([false, true])(
  'reports a watchdog silence (started=%s) as a timeout the session retries',
  async (started) => {
    vi.useFakeTimers();
    const run = guardStream((_model, _context) => {
      const stream = createAssistantMessageEventStream();
      if (started) stream.push({ type: 'start', partial });
      return stream;
    }, vi.fn());
    const result = await run(model, context);
    await vi.advanceTimersByTimeAsync(started ? 3600000 : 300000);
    const message = await result.result();
    expect(message.stopReason).toBe('error');
    expect(isRetryableAssistantError(message)).toBe(true);
  },
);

it('honors model deadlines below one polling interval and a shorter caller deadline', async () => {
  vi.useFakeTimers();
  vi.stubEnv('NISYRO_LLM_FIRST_EVENT_TIMEOUT_MS', '1000');
  vi.stubEnv(
    'NISYRO_LLM_MODEL_TIMEOUTS',
    JSON.stringify({ m: { firstEventMs: 100, idleMs: 200 } }),
  );
  const run = guardStream(() => createAssistantMessageEventStream(), vi.fn());
  const outputs = await Promise.all([
    run(model, context, { timeoutMs: 50 }),
    run(model, context),
    run({ ...model, id: 'other' }, context),
  ]);
  const settled: number[] = [];
  outputs.forEach((output, i) => void output.result().then(() => settled.push(i)));
  for (const [i, ms] of [50, 50, 900].entries()) {
    await vi.advanceTimersByTimeAsync(ms - 1);
    expect(settled).toHaveLength(i);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled.at(-1)).toBe(i);
  }
});

it('honors per-model timeout settings before environment overrides', async () => {
  vi.useFakeTimers();
  vi.stubEnv('NISYRO_LLM_STREAM_IDLE_TIMEOUT_MS', '3600000');
  vi.stubEnv(
    'NISYRO_LLM_MODEL_TIMEOUTS',
    JSON.stringify({ m: { firstEventMs: 900, idleMs: 900, requestMs: 900 } }),
  );
  const source = createAssistantMessageEventStream();
  const run = guardStream(() => source, vi.fn());
  const output = await run(
    { ...model, firstEventTimeoutMs: 100, streamIdleTimeoutMs: 200 } as Model<'openai-completions'>,
    context,
  );
  let settled = false;
  void output.result().then(() => (settled = true));
  source.push({ type: 'start', partial });
  await vi.advanceTimersByTimeAsync(199);
  expect(settled).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(settled).toBe(true);
  expect((await output.result()).stopReason).toBe('error');
});

it('bounds a streaming request by the per-model request timeout', async () => {
  vi.useFakeTimers();
  const source = createAssistantMessageEventStream();
  const run = guardStream(() => source, vi.fn());
  const output = await run(
    { ...model, requestTimeoutMs: 250 } as Model<'openai-completions'>,
    context,
  );
  let settled = false;
  void output.result().then(() => (settled = true));
  for (const [index, ms] of [50, 100, 50].entries()) {
    source.push({
      type: 'text_delta',
      partial,
      contentIndex: 0,
      delta: String(index),
    });
    await vi.advanceTimersByTimeAsync(ms);
  }
  expect(settled).toBe(false);
  await vi.advanceTimersByTimeAsync(50);
  expect(settled).toBe(true);
  expect((await output.result()).stopReason).toBe('error');
});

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
  const result = await (await run(model, context)).result();
  expect(result.stopReason).toBe('error');
  expect(isRetryableAssistantError(result)).toBe(false);
});

it('releases a provider iterator that ignores cancellation when the watchdog fires', async () => {
  vi.useFakeTimers();
  let released = false;
  const pending = new Promise<never>(() => {});
  const source = {
    [Symbol.asyncIterator]() {
      return {
        next: () => pending,
        return: async () => {
          released = true;
          return { done: true as const, value: undefined };
        },
      };
    },
    result: () => pending,
  };
  const run = guardStream(() => source as never, vi.fn());
  const output = await run(model, context);
  await vi.advanceTimersByTimeAsync(300000);

  expect((await output.result()).stopReason).toBe('error');
  expect(released).toBe(true);
});

it.each([false, true])(
  'keeps recent images within budget and retries a 413 once on a smaller request copy (started=%s)',
  async (started) => {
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
        if (started) stream.push({ type: 'start', partial });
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
  },
);

it('enforces the encoded image limit and includes resizing in the first event deadline', async () => {
  vi.useFakeTimers();
  const small = { ...model, inputLimits: { images: { resize: { maxBytes: 7 } } } };
  const input = normalizeContext({
    messages: [
      {
        role: 'user',
        timestamp: 1,
        content: [{ type: 'image', mimeType: 'image/png', data: 'aW1hZ2U=' }],
      },
    ],
  });
  const resize = vi.fn(async () => null);
  expect(
    (await requestMedia(input.messages, small, resize, new AbortController().signal)).count,
  ).toBe(0);
  expect(resize).toHaveBeenCalledOnce();
  const stream = vi.fn();
  const output = await guardStream(stream, () => new Promise(() => {}))(small, input);
  await vi.advanceTimersByTimeAsync(300000);
  expect((await output.result()).stopReason).toBe('error');
  expect(stream).not.toHaveBeenCalled();
});

it('prefers recent images when a vision provider declares no image count', async () => {
  const history = Array.from({ length: 24 }, (_, i) => ({
    role: 'user' as const,
    timestamp: i,
    content: [{ type: 'image' as const, mimeType: 'image/png', data: String(i) }],
  }));
  const result = await requestMedia(history, model, vi.fn(), new AbortController().signal);
  expect(result.count).toBe(20);
  expect(result.messages.slice(4)).toEqual(history.slice(4));
  expect(result.messages[3]).toMatchObject({ content: [{ type: 'text' }] });
  expect(history[3]?.content[0]?.type).toBe('image');
});

it.each([
  ['This model does not support image inputs', false, 2],
  ['Invalid image format', false, 2],
  ['Invalid image format', true, 1],
  ['Invalid API key', false, 1],
] as const)(
  'retries only an uncommitted media rejection: %s (committed=%s)',
  async (errorMessage, committed, attempts) => {
    const requests: number[] = [];
    const run = guardStream((_model, request) => {
      requests.push(
        request.messages.flatMap((m) =>
          typeof m.content === 'string' ? [] : m.content.filter((block) => block.type === 'image'),
        ).length,
      );
      const stream = createAssistantMessageEventStream();
      stream.push({ type: 'start', partial });
      if (committed) stream.push({ type: 'text_delta', partial, contentIndex: 0, delta: 'hello' });
      stream.push({
        type: 'error',
        reason: 'error',
        error: { ...partial, stopReason: 'error', errorMessage },
      });
      return stream;
    }, vi.fn());
    expect((await (await run(model, context)).result()).stopReason).toBe('error');
    expect(requests).toEqual(attempts === 2 ? [2, 0] : [2]);
  },
);

it('reports separate redacted attempts for media fallback and transport failure', async () => {
  const events: unknown[] = [];
  const diagnostics = channel('nisyro.agent.model.attempt');
  const collect = (value: unknown) => events.push(value);
  diagnostics.subscribe(collect);
  try {
    let attempt = 0;
    const run = guardStream(
      () => {
        const source = createAssistantMessageEventStream();
        source.push({ type: 'start', partial });
        if (attempt)
          source.push({ type: 'text_delta', partial, contentIndex: 0, delta: 'private reply' });
        const errorMessage = attempt++ ? 'ECONNRESET private host' : '413 private URL';
        source.push({
          type: 'error',
          reason: 'error',
          error: { ...partial, stopReason: 'error', errorMessage },
        });
        return source;
      },
      async () => null,
    );
    const output = await run(model, context);
    await output.result();
    expect(events).toMatchObject([
      { failure: 'media', mediaRetry: 'reduce', eventCount: 2, imageCount: 2, firstOutputMs: null },
      {
        failure: 'network',
        mediaFallback: 'reduce',
        eventCount: 3,
        imageCount: 0,
        firstOutputMs: expect.any(Number),
      },
    ]);
    expect(JSON.stringify(events)).not.toContain('private');
  } finally {
    diagnostics.unsubscribe(collect);
  }
});

it('releases a silent provider on steering and leaves the turn signal available for resending', async () => {
  const turn = new AbortController();
  const source = createAssistantMessageEventStream();
  let request: AbortSignal | undefined;
  let steer: (() => void) | undefined;
  const run = guardStream(
    (_model, _context, options) => {
      request = options?.signal;
      return source;
    },
    vi.fn(),
    (interrupt) => {
      steer = interrupt;
      return () => {
        steer = undefined;
      };
    },
  );
  const diagnostics = channel('nisyro.agent.model.attempt');
  const collect = vi.fn();
  diagnostics.subscribe(collect);
  try {
    const output = await run(model, context, { signal: turn.signal });
    source.push({ type: 'start', partial });
    await vi.waitFor(() => expect(request).toBeDefined());
    steer?.();
    expect(await output.result()).toMatchObject({ stopReason: 'stop', content: [] });
    expect(collect).toHaveBeenCalledTimes(1);
    expect(collect.mock.calls[0]?.[0]).toMatchObject({
      outcome: 'steered',
      failure: null,
      firstOutputMs: null,
    });
  } finally {
    diagnostics.unsubscribe(collect);
  }
  expect(request?.aborted).toBe(true);
  expect(turn.signal.aborted).toBe(false);
  expect(steer).toBeUndefined();
});

it('retains bounded draft context without replaying tool calls, redacted reasoning or signatures', async () => {
  const source = createAssistantMessageEventStream();
  let steer: (() => void) | undefined;
  const run = guardStream(
    () => source,
    vi.fn(),
    (interrupt) => {
      steer = interrupt;
      return () => {
        steer = undefined;
      };
    },
  );
  const output = await run(model, context);
  const iterator = output[Symbol.asyncIterator]();
  const draft = Array.from({ length: 300 }, (_, i) => String(i)).join(' ');
  const current: AssistantMessage = { ...partial, content: [{ type: 'text', text: draft }] };
  source.push({ type: 'text_delta', partial: current, contentIndex: 0, delta: draft });
  await iterator.next();
  current.content.push(
    { type: 'thinking', thinking: 'private-block', redacted: true },
    {
      type: 'thinking',
      thinking: draft + ' recent-direction',
      thinkingSignature: 'opaque-signature',
    },
    {
      type: 'toolCall',
      id: 'call-123',
      name: 'lookup',
      arguments: { path: 'src/main.ts', token: 'secret', query: draft },
    },
  );
  source.push({
    type: 'toolcall_delta',
    partial: current,
    contentIndex: 3,
    delta: '{"path":"src/main.ts"',
  });
  await iterator.next();
  steer?.();
  const boundary = await output.result();
  expect(boundary.content).toEqual([]);
  const replay = JSON.stringify(modelInputMessages([boundary]));
  expect(replay).toContain(draft.slice(-512));
  expect(replay).toContain('recent-direction');
  expect(replay).toContain('lookup');
  expect(replay).toContain('src/main.ts');
  expect(replay).not.toMatch(/private-block|opaque-signature|call-123/);
  expect(String(boundary.diagnostics?.[0]?.details?.draft).length).toBeLessThanOrEqual(2400);
  expect(replay).not.toContain(draft);
  expect(replay).not.toContain('secret');
  expect(steer).toBeUndefined();
});

it('preserves unquoted integer IDs across interleaved tool streams and final message copies', async () => {
  const source = createAssistantMessageEventStream();
  const output = await guardStream(() => source, vi.fn())(model, context);
  const raw = [
    '{"records":[{"id":9007199254740993,"count":9007199254740991}],"ratio":0.456,"power":1e20}',
    '{"id":-123456789012345678901234567890,"text":"1234567890123456789"}',
  ];
  const calls = raw.map((json, index) => ({
    type: 'toolCall' as const,
    id: String(index),
    name: 'lookup',
    arguments: JSON.parse(json),
  }));
  const message: AssistantMessage = {
    ...partial,
    content: structuredClone(calls),
    stopReason: 'toolUse',
  };
  for (let index = 0; index < Math.max(...raw.map((value) => value.length)); index += 7) {
    raw.forEach((value, contentIndex) => {
      if (index < value.length)
        source.push({
          type: 'toolcall_delta',
          contentIndex,
          delta: value.slice(index, index + 7),
          partial,
        });
    });
  }
  calls.forEach((toolCall, contentIndex) =>
    source.push({ type: 'toolcall_end', contentIndex, toolCall, partial }),
  );
  source.push({ type: 'done', reason: 'toolUse', message });
  const result = await output.result();
  expect(result.content).toMatchObject([
    {
      arguments: {
        records: [{ id: '9007199254740993', count: Number.MAX_SAFE_INTEGER }],
        ratio: 0.456,
        power: 1e20,
      },
    },
    { arguments: { id: '-123456789012345678901234567890', text: '1234567890123456789' } },
  ]);
  expect(calls).toEqual(result.content);
});

it('keeps authoritative provider arguments when deltas are incomplete or replaced', async () => {
  const source = createAssistantMessageEventStream();
  const output = await guardStream(() => source, vi.fn())(model, context);
  const calls = ['{"id":9007199254740993', '{"id":9007199254740993}'].map((delta, contentIndex) => {
    source.push({ type: 'toolcall_delta', contentIndex, delta, partial });
    return {
      type: 'toolCall' as const,
      id: String(contentIndex),
      name: 'lookup',
      arguments: { id: 'corrected' },
    };
  });
  source.push({
    type: 'done',
    reason: 'toolUse',
    message: { ...partial, content: calls, stopReason: 'toolUse' },
  });
  expect((await output.result()).content).toMatchObject([
    { arguments: { id: 'corrected' } },
    { arguments: { id: 'corrected' } },
  ]);
});

it('detects precision lost during schema coercion but allows exact numeric and string fields', () => {
  const call = {
    type: 'toolCall' as const,
    id: 'job',
    name: 'lookup',
    arguments: { ids: ['9007199254740992', '9007199254740993'] },
  };
  const validate = (type: 'integer' | 'string') =>
    validateToolArguments(
      {
        name: 'lookup',
        description: 'lookup',
        parameters: { type: 'object', properties: { ids: { type: 'array', items: { type } } } },
      },
      call,
    );
  expect(roundedIntegerPath(call.arguments, validate('integer'))).toBe('arguments.ids[1]');
  expect(roundedIntegerPath(call.arguments, validate('string'))).toBeUndefined();
});

it('preserves a usable image when a newer strip or tiny image would consume the only slot', async () => {
  const png = (width: number, height: number) => {
    const header = Buffer.from('89504e470d0a1a0a0000000d494844520000000000000000', 'hex');
    header.writeUInt32BE(width, 16);
    header.writeUInt32BE(height, 20);
    return { type: 'image' as const, mimeType: 'image/png', data: header.toString('base64') };
  };
  const valid = png(1600, 8);
  const history = [
    { role: 'user' as const, timestamp: 10, content: [valid, png(8, 1601), png(2, 3)] },
  ];
  const result = await requestMedia(
    history,
    { ...model, inputLimits: { images: { maxPerRequest: 1 } } },
    vi.fn(),
    new AbortController().signal,
  );
  expect(result.count).toBe(1);
  expect(result.messages[0]?.content).toMatchObject([valid, { type: 'text' }, { type: 'text' }]);
  expect(history[0]?.content.every((item) => item.type === 'image')).toBe(true);
});

it('rejects a blank summary before file lists can hide it while allowing normal empty replies', async () => {
  let compacting = true;
  const listen = vi.fn(() => () => {});
  const guarded = guardStream(
    () => {
      const source = createAssistantMessageEventStream();
      source.push({
        type: 'done',
        reason: 'stop',
        message: {
          ...partial,
          stopReason: 'stop',
          content: [
            { type: 'thinking', thinking: 'internal' },
            { type: 'text', text: '  ' },
          ],
        },
      });
      return source;
    },
    async () => null,
    listen,
    () => compacting,
  );
  const request = async () => (await guarded(model, normalizeContext({ messages: [] }))).result();
  expect(await request()).toMatchObject({ stopReason: 'error' });
  expect(listen).not.toHaveBeenCalled();
  compacting = false;
  expect(await request()).toMatchObject({ stopReason: 'stop' });
});

it('keeps the current user attachment ahead of tool screenshots without changing the saved history', async () => {
  const messages = [
    ...context.messages,
    {
      role: 'toolResult' as const,
      toolCallId: 'screenshot',
      toolName: 'read',
      isError: false,
      timestamp: 3,
      content: [
        { type: 'text' as const, text: 'result' },
        { type: 'image' as const, mimeType: 'image/png', data: 'later' },
      ],
    },
  ];
  const original = structuredClone(messages);
  const request = await requestMedia(
    messages,
    { ...model, inputLimits: { images: { maxPerRequest: 1 } } },
    vi.fn(),
    new AbortController().signal,
  );
  expect(request.messages[1]).toEqual(messages[1]);
  expect(request.messages.at(-1)).toMatchObject({
    toolCallId: 'screenshot',
    content: [{ text: 'result' }, { type: 'text' }],
  });
  expect(request.stats).toMatchObject({ total: 3, omitted: 2 });
  expect(messages).toEqual(original);
});

it('reuses resized images across text appends and applies new limits when a model changes', async () => {
  const input = normalizeContext({
    messages: [
      {
        role: 'user',
        timestamp: 1,
        content: [{ type: 'image', mimeType: 'image/png', data: 'aW1hZ2U=' }],
      },
    ],
  });
  const resize = vi.fn(
    async (_bytes: Uint8Array, _mimeType: string, options?: { maxWidth?: number }) => ({
      data: options?.maxWidth === 64 ? 'YWJj' : 'ZGVm',
      mimeType: 'image/png',
      originalWidth: 512,
      originalHeight: 512,
      width: 64,
      height: 64,
      wasResized: true,
    }),
  );
  const requests: unknown[] = [];
  const run = guardStream((_model, request) => {
    requests.push(request.messages[0]);
    const stream = createAssistantMessageEventStream();
    stream.end({ ...partial, stopReason: 'stop' });
    return stream;
  }, resize);
  for (const width of [64, 64, 128]) {
    await (
      await run(
        { ...model, inputLimits: { images: { resize: { maxWidth: width } } } },
        structuredClone(input),
      )
    ).result();
    input.messages.push({ role: 'user', timestamp: 2, content: 'continue' });
  }
  expect(requests[0]).toEqual(requests[1]);
  expect(requests[2]).not.toEqual(requests[1]);
  expect(resize).toHaveBeenCalledTimes(2);
});

it('does not resend the same payload when a provider rejects a request with small images', async () => {
  const messages = [
    {
      role: 'user' as const,
      timestamp: 1,
      content: [{ type: 'image' as const, mimeType: 'image/png', data: 'aW1hZ2U=' }],
    },
  ];
  const unchanged = async () => ({
    data: 'aW1hZ2U=',
    mimeType: 'image/png',
    originalWidth: 512,
    originalHeight: 512,
    width: 512,
    height: 512,
    wasResized: false,
  });
  const request = await requestMedia(
    messages,
    model,
    unchanged,
    new AbortController().signal,
    'reduce',
  );
  expect(request.count).toBe(0);
  expect(request.messages[0]).toMatchObject({ content: [{ type: 'text' }] });
});

it.each(['throw', 'reject', 'result', 'iterator'] as const)(
  'recovers a media rejection delivered through %s before content',
  async (delivery) => {
    const attempts: number[] = [];
    const run = guardStream((_model, request) => {
      attempts.push(
        request.messages.flatMap((message) =>
          typeof message.content === 'string'
            ? []
            : message.content.filter((block) => block.type === 'image'),
        ).length,
      );
      const stream = createAssistantMessageEventStream();
      if (attempts.length === 1) {
        const errorMessage = 'Invalid image format';
        if (delivery === 'throw') throw Error(errorMessage);
        if (delivery === 'reject') return Promise.reject(Error(errorMessage));
        if (delivery === 'iterator') {
          vi.spyOn(stream, Symbol.asyncIterator).mockImplementation(async function* () {
            yield { type: 'start' as const, partial };
            throw Error(errorMessage);
          });
          return stream;
        }
        stream.end({ ...partial, stopReason: 'error', errorMessage });
        return stream;
      }
      stream.push({ type: 'start', partial });
      stream.push({
        type: 'done',
        reason: 'stop',
        message: { ...partial, stopReason: 'stop', content: [{ type: 'text', text: 'answer' }] },
      });
      return stream;
    }, vi.fn());
    const output = await run(model, context);
    const events: string[] = [];
    for await (const event of output) events.push(event.type);
    expect((await output.result()).stopReason).toBe('stop');
    expect(events).toEqual(['start', 'done']);
    expect(attempts).toEqual([2, 0]);
  },
);

it('keeps a partial reply when an iterator throws after delivering output', async () => {
  const stream = createAssistantMessageEventStream();
  const started: AssistantMessage = {
    ...partial,
    content: [{ type: 'text', text: 'first words' }],
  };
  vi.spyOn(stream, Symbol.asyncIterator).mockImplementation(async function* () {
    yield { type: 'text_delta' as const, contentIndex: 0, delta: 'first words', partial: started };
    throw Error('413 payload too large');
  });
  const provider = vi.fn(() => stream);
  const output = await guardStream(provider, vi.fn())(model, context);
  expect(await output.result()).toMatchObject({ stopReason: 'error', content: started.content });
  expect(provider).toHaveBeenCalledOnce();
});

it('allows only one media retry even when both attempts throw before opening a stream', async () => {
  const provider = vi.fn(() => {
    throw Error('413 payload too large');
  });
  const output = await guardStream(provider, async () => null)(model, context);
  expect((await output.result()).stopReason).toBe('error');
  expect(provider).toHaveBeenCalledTimes(2);
});
