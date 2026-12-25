import { guardStream } from '../../../../../src/core/agent/stream/stream-guard';
import { normalizeContext } from '@earendil-works/pi-ai';
import { WireHistory } from '../../../../../src/core/agent/turn/provider/wire-observation';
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

import {
  RequestPayload,
  type FileTransport,
} from '../../../../../src/core/agent/turn/provider/payload';
import { completeAuxiliary } from '../../../../../src/core/agent/turn/provider/completion';
import { withLLMRetry } from '../../../../../src/core/agent/turn/provider/llm-retry';
import { summarizeProviderError } from '../../../../../src/core/agent/turn/provider/provider-error-summary';
const origin = 'https://model.example';
const route = { ...model, api: 'anthropic-messages' as const, baseUrl: origin + '/v1' };
const config: FileTransport = {
  provider: model.provider,
  origin,
  endpoint: origin + '/files',
  referenceScheme: 'file://',
  ttlSeconds: 300,
  headers: {},
};
const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'YQ==' } };
const body = { messages: [{ role: 'user', content: [image, image] }] };
const signal = new AbortController().signal;
it('deduplicates uploads and does not mutate history', async () => {
  const fetch = vi.fn(async () =>
    Response.json({ base_resp: { status_code: 0 }, file: { file_id: 'one' } }),
  );
  const request = new RequestPayload({ ...config, fetch });
  const first = await request.patch(route, body, signal);
  expect(first).toEqual({
    messages: [
      {
        role: 'user',
        content: Array.from({ length: 2 }, () => ({
          type: 'image',
          source: { type: 'url', url: 'file://one' },
        })),
      },
    ],
  });
  expect(await request.patch(route, body, signal)).toEqual(first);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(image.source.type).toBe('base64');
});
it('keeps inline data when a route changes or an upload fails', async () => {
  const fetch = vi.fn(async () => new Response('', { status: 503 }));
  const request = new RequestPayload({ ...config, fetch });
  expect(
    await request.patch({ ...route, baseUrl: 'https://other.example' }, body, signal),
  ).toBeUndefined();
  expect(await request.patch(model, body, signal)).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
  expect(await request.patch(route, body, signal)).toBeUndefined();
  expect(fetch).toHaveBeenCalledTimes(1);
});
it('sends no requests after cancellation', async () => {
  const fetch = vi.fn();
  const request = new RequestPayload({ ...config, fetch });
  await expect(request.patch(route, body, AbortSignal.abort())).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
});
it('does not include arbitrary error content in diagnostics', () => {
  const report = summarizeProviderError(
    JSON.stringify({
      error: {
        message: 'private project notes',
        code: 'rate_limit_exceeded',
        secret: 'private-key',
      },
    }),
  );
  expect(JSON.stringify(report)).not.toContain('private');
});
function answer(error?: string) {
  const stream = createAssistantMessageEventStream();
  if (error)
    stream.push({
      type: 'error',
      reason: 'error',
      error: { ...partial, stopReason: 'error', errorMessage: error },
    });
  else
    stream.push({
      type: 'done',
      reason: 'stop',
      message: { ...partial, stopReason: 'stop', content: [{ type: 'text', text: 'ok' }] },
    });
  return stream;
}
it('returns auxiliary completions through the stream adapter', async () => {
  expect(
    (await completeAuxiliary('title', () => answer(), model, { messages: [] })).stopReason,
  ).toBe('stop');
});
it('recovers a transient failure once and settles the logical call once', async () => {
  let n = 0;
  const settle = vi.fn();
  const complete = withLLMRetry(() => answer(++n === 1 ? '503 Service unavailable' : undefined), {
    scope: 'title',
    sessionId: 's',
    turnId: 't',
    policy: { maxRetries: 1 },
    sleep: async () => {},
    onCallSettled: settle,
  });
  const stream = await complete(model, { messages: [] });
  const events = [];
  for await (const event of stream) events.push(event.type);
  expect(events).toEqual(['done']);
  expect(n).toBe(2);
  expect((await stream.result()).stopReason).toBe('stop');
  expect(settle).toHaveBeenCalledTimes(1);
});

it('separates retries and reports only counts and content-free prefix changes', () => {
  const history = new WireHistory();
  const first = history.begin(model);
  first.capture({ messages: [{ role: 'user', content: 'secret' }] });
  first.observe({ choices: [{ index: 0, delta: { content: 'secret' } }] });
  const failure = first.finish({ ...partial, stopReason: 'error' });
  expect(failure).toMatchObject({ events: 1 });
  expect(JSON.stringify(failure)).not.toContain('secret');
  const req = history.begin(model);
  req.capture({ messages: [{ role: 'user', content: 'secret' }] });
  req.observe({
    choices: [{ index: 0, delta: { role: 'assistant', content: 'secret' }, finish_reason: 'stop' }],
  });
  const result = req.finish({ ...partial, stopReason: 'stop' });
  expect(result).toMatchObject({ events: 1, shape: { text: 1, tools: 0, finish: true } });
  expect(JSON.stringify(result)).not.toContain('secret');
  const next = history.begin(model);
  next.capture({
    messages: [
      { role: 'user', content: 'secret' },
      { role: 'assistant', content: 'done' },
    ],
  });
  expect(next.finish({ ...partial, stopReason: 'stop' })?.prefix?.relation).toBe('APPEND_ONLY');
});
it('recognizes a completed Messages call and a Responses function call', () => {
  const history = new WireHistory();
  const req = history.begin(route);
  req.observe({ type: 'message_start', message: { role: 'assistant', content: [] } });
  req.observe({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
  req.observe({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } });
  req.observe({ type: 'message_delta', delta: { stop_reason: 'end_turn' } });
  expect(req.finish(partial)).toMatchObject({ shape: { finish: true, text: 1 } });
  const response = history.begin({ ...model, api: 'openai-responses' });
  response.observe({
    type: 'response.completed',
    response: {
      status: 'completed',
      output: [{ type: 'function_call', name: 'read', arguments: '{}' }],
    },
  });
  expect(response.finish(partial)).toMatchObject({ shape: { tools: 1 }, toolCountMismatch: true });
});

it.each([
  ['429', 'false', '0', 1],
  ['503', 'true', '1', 2],
  ['503', 'true', '45', 1],
  ['403', 'true', '0', 1],
])(
  'applies response retry hints without bypassing limits or permanent errors: %s, %s, %s',
  async (status, allow, wait, expected) => {
    let count = 0;
    const sleep = vi.fn(async () => {});
    const complete = withLLMRetry(
      async (m, _context, options) => {
        count++;
        if (count === 1) {
          await options?.onResponse?.(
            { status: Number(status), headers: { 'x-should-retry': allow, 'retry-after': wait } },
            m,
          );
          return answer('request failed');
        }
        return answer();
      },
      { sessionId: 's', turnId: 't', scope: 'title', policy: { maxRetries: 1 }, sleep },
    );
    const reply = await (await complete(model, { messages: [] })).result();
    expect(count).toBe(expected);
    expect(reply.stopReason).toBe(expected === 2 ? 'stop' : 'error');
    if (expected === 2) expect(sleep).toHaveBeenCalledWith(1000, undefined);
    else expect(sleep).not.toHaveBeenCalled();
  },
);

it('shares uploads but cancels each consumer independently', async () => {
  const pending = Promise.withResolvers<Response>();
  const fetch = vi.fn((_target: unknown, _options?: RequestInit) => pending.promise);
  const request = new RequestPayload({ ...config, fetch });
  const first = new AbortController();
  const left = request.patch(route, body, first.signal);
  const right = request.patch(route, body, signal);
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  first.abort();
  await expect(left).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
  pending.resolve(Response.json({ id: 'shared' }));
  expect(JSON.stringify(await right)).toContain('file://shared');
  expect(fetch).toHaveBeenCalledOnce();
});
it('aborts abandoned uploads even if the transport ignores signals and permits a new attempt', async () => {
  const fetch = vi.fn(
    (_target: unknown, _options?: RequestInit) => new Promise<Response>(() => {}),
  );
  const request = new RequestPayload({ ...config, fetch });
  const consumer = new AbortController();
  const pending = request.patch(route, body, consumer.signal);
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  consumer.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  fetch.mockResolvedValueOnce(Response.json({ id: 'another' }));
  expect(JSON.stringify(await request.patch(route, body, signal))).toContain('file://another');
});
it('rejects an in-flight publication after credential rotation and separates cached results', async () => {
  const pending = Promise.withResolvers<Response>();
  const fetch = vi.fn(() => pending.promise);
  const headers = { authorization: 'one' };
  const request = new RequestPayload({ ...config, headers, fetch });
  const left = request.patch(route, body, signal);
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  headers.authorization = 'two';
  pending.resolve(Response.json({ id: 'stale' }));
  expect(await left).toBeUndefined();
  fetch.mockResolvedValueOnce(Response.json({ id: 'fresh' }));
  expect(JSON.stringify(await request.patch(route, body, signal))).toContain('file://fresh');
  expect(fetch).toHaveBeenCalledTimes(2);
});
it('keeps all inline parts when a tool attachment fails and rejects malformed batches before dispatch', async () => {
  const other = { ...image, source: { ...image.source, data: 'Yg==' } };
  const envelope = {
    messages: [{ role: 'user', content: [image, { type: 'tool_result', content: [other] }] }],
  };
  const fetch = vi
    .fn(async () => Response.json({ id: 'one' }))
    .mockResolvedValueOnce(Response.json({ id: 'one' }))
    .mockResolvedValueOnce(Response.json({ id: 'two', error: 'failed' }));
  const request = new RequestPayload({ ...config, fetch });
  expect(await request.patch(route, envelope, signal)).toBeUndefined();
  expect(JSON.stringify(envelope)).not.toContain('file://');
  const invalid = { ...image, source: { ...image.source, data: '!' } };
  expect(
    await request.patch(route, { messages: [{ role: 'user', content: [other, invalid] }] }, signal),
  ).toBeUndefined();
  expect(fetch).toHaveBeenCalledTimes(2);
});
it('bounds simultaneous network uploads across distinct patches', async () => {
  let running = 0;
  let peak = 0;
  const fetch = vi.fn(async () => {
    running++;
    peak = Math.max(peak, running);
    await new Promise((resolve) => setImmediate(resolve));
    running--;
    return Response.json({ id: 'stored' });
  });
  const request = new RequestPayload({ ...config, fetch });
  const all = await Promise.all(
    Array.from({ length: 12 }, (_, i) =>
      request.patch(
        route,
        {
          messages: [
            {
              role: 'user',
              content: [
                {
                  ...image,
                  source: { ...image.source, data: Buffer.from(String(i)).toString('base64') },
                },
              ],
            },
          ],
        },
        signal,
      ),
    ),
  );
  expect(peak).toBe(3);
  expect(all.every(Boolean)).toBe(true);
});

it.each([
  { blocked: false, produced: false, expected: 2 },
  { blocked: true, produced: false, expected: 1 },
  { blocked: false, produced: true, expected: 1 },
])(
  'replays a rejected reference with inline data only before commitment: %o',
  async ({ blocked, produced, expected }) => {
    const sent: unknown[] = [];
    const fetch = vi.fn(async () => Response.json({ id: 'ref' }));
    const stream = guardStream(
      async (active, _context, options) => {
        const payload = await options?.onPayload?.(body, active);
        sent.push(payload ?? body);
        const source = createAssistantMessageEventStream();
        if (sent.length === 1) {
          await options?.onResponse?.(
            { status: 400, headers: blocked ? { 'x-should-retry': 'false' } : {} },
            active,
          );
          if (produced)
            await options?.onProviderStreamEvent?.(
              { type: 'content_block_start', content_block: { type: 'tool_use' } },
              active,
            );
          source.push({
            type: 'error',
            reason: 'error',
            error: {
              ...partial,
              api: active.api,
              stopReason: 'error',
              errorMessage: 'uploaded file has expired',
            },
          });
        } else
          source.push({
            type: 'done',
            reason: 'stop',
            message: { ...partial, api: active.api, stopReason: 'stop' },
          });
        return source;
      },
      async () => null,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { ...config, fetch },
    );
    const result = await stream(
      route,
      normalizeContext({ messages: [{ role: 'user', content: 'hello', timestamp: 1 }] }),
    );
    const reply = await result.result();
    expect(sent).toHaveLength(expected);
    expect(fetch).toHaveBeenCalledOnce();
    expect(JSON.stringify(sent[0])).toContain('file://ref');
    if (expected === 2) {
      expect(sent[1]).toBe(body);
      expect(reply.stopReason).toBe('stop');
    }
  },
);
