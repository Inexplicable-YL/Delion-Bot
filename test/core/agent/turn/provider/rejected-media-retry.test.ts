import { TraceScope } from '../../../../../src/core/data/diagnostics/trace';
import { observeTurn } from '../../../../../src/core/agent/turn/runner/report';
import { auditWriter } from '../../../../../src/core/data/diagnostics/audit-writer';
import { channel } from 'node:diagnostics_channel';
import { expect, it, vi } from 'vitest';
import {
  createAssistantMessageEventStream,
  normalizeContext,
  type AssistantMessage,
  type Model,
  type TranscriptContext,
} from '@earendil-works/pi-ai';
import { guardStream, type RequestMeter } from '../../../../../src/core/agent/stream/stream-guard';
import { withLLMStreamTimeouts } from '../../../../../src/core/agent/turn/provider/llm-stream-timeout';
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

const reject = 'invalid params, 410 (2013)';
function images(input: TranscriptContext) {
  return input.messages.flatMap((m) =>
    Array.isArray(m.content) ? m.content.flatMap((b) => (b.type === 'image' ? [b.data] : [])) : [],
  );
}
function outcome(errorMessage?: string, committed = false) {
  const source = createAssistantMessageEventStream();
  source.push({ type: 'start', partial });
  if (committed)
    source.push({ type: 'text_delta', contentIndex: 0, partial, delta: 'already started' });
  if (errorMessage)
    source.push({
      type: 'error',
      reason: 'error',
      error: {
        ...partial,
        usage: { ...partial.usage, input: 17 },
        stopReason: 'error',
        errorMessage,
      },
    });
  else
    source.push({
      type: 'done',
      reason: 'stop',
      message: { ...partial, usage: { ...partial.usage, input: 12 }, stopReason: 'stop' },
    });
  return source;
}
it('charges physical requests and remembers a rejection only for the same endpoint', async () => {
  const sent: string[][] = [];
  const accounted: string[][] = [];
  const usage: number[] = [];
  const meter: RequestMeter = (input) => {
    accounted.push(images(input));
    return (reply) => {
      usage.push(reply.usage.input);
    };
  };
  const records: unknown[] = [];
  const collect = (event: unknown) => {
    records.push(event);
  };
  const attempts = channel('nisyro.agent.model.attempt');
  const media = channel('nisyro.agent.turn.media');
  const notes: unknown[] = [];
  const note = (event: unknown) => {
    notes.push(event);
  };
  attempts.subscribe(collect);
  media.subscribe(note);
  try {
    const run = guardStream(
      (_model, input) => {
        sent.push(images(input));
        return outcome(sent.length === 1 ? reject : undefined);
      },
      vi.fn(),
      undefined,
      undefined,
      undefined,
      meter,
    );
    const endpoint = { ...model, baseUrl: 'https://private.invalid' };
    const output = await run(endpoint, context);
    const events = [];
    for await (const e of output) events.push(e.type);
    expect(events).toEqual(['start', 'done']);
    await (await run(endpoint, context)).result();
    await (await run(model, context)).result();
    expect(sent).toEqual([['old', 'new'], ['old'], ['old'], ['old', 'new']]);
    expect(images(context)).toEqual(['old', 'new']);
    expect(accounted).toEqual(sent);
    expect(usage).toEqual([17, 12, 12, 12]);
    expect(records).toMatchObject([
      { failure: 'media', imageCount: 2, mediaRetry: 'content', inputTokens: 17 },
      { outcome: 'stop', mediaFallback: 'content', imageCount: 1, omittedImageCount: 1 },
      { rememberedOmissionCount: 1, imageCount: 1 },
      { rememberedOmissionCount: 0, imageCount: 2 },
    ]);
    expect(notes).toHaveLength(3);
    expect(JSON.stringify([records, notes])).not.toContain('private.invalid');
  } finally {
    attempts.unsubscribe(collect);
    media.unsubscribe(note);
  }
});
it('keeps the newest image when the provider enforces a count limit', async () => {
  const sent: string[][] = [];
  const run = guardStream((_model, input) => {
    sent.push(images(input));
    return outcome(sent.length === 1 ? 'the num of images is larger than the limit: 1' : undefined);
  }, vi.fn());
  await (await run(model, context)).result();
  await (await run(model, context)).result();
  expect(sent).toEqual([['old', 'new'], ['new'], ['new']]);
});
it('returns the actual terminal error and never learns from an unsuccessful retry', async () => {
  const sent: string[][] = [];
  const run = guardStream((_model, input) => {
    sent.push(images(input));
    return outcome([reject, 'ECONNRESET'][sent.length - 1]);
  }, vi.fn());
  expect((await (await run(model, context)).result()).errorMessage).toBe('Network error');
  await (await run(model, context)).result();
  expect(sent).toEqual([['old', 'new'], ['old'], ['old', 'new']]);
});
it('checks the budget before resending and stops without a second provider call', async () => {
  const send = vi.fn(() => outcome(reject));
  const charge = vi.fn();
  let requests = 0;
  const run = guardStream(send, vi.fn(), undefined, undefined, undefined, () => {
    if (++requests > 1) throw new Error('budget exhausted');
    return charge;
  });
  expect((await (await run(model, context)).result()).stopReason).toBe('error');
  expect(requests).toBe(2);
  expect(send).toHaveBeenCalledTimes(1);
  expect(charge).toHaveBeenCalledTimes(1);
});
it('never replays committed output after a content rejection', async () => {
  const send = vi.fn(() => outcome(reject, true));
  const run = guardStream(send, vi.fn());
  expect((await (await run(model, context)).result()).stopReason).toBe('error');
  expect(send).toHaveBeenCalledTimes(1);
});
it('does not send a scheduled retry after cancellation', async () => {
  const abort = new AbortController();
  const send = vi.fn(() => outcome(reject));
  const run = guardStream(
    send,
    vi.fn(),
    undefined,
    undefined,
    undefined,
    () => () => abort.abort(),
  );
  const result = await (await run(model, context, { signal: abort.signal })).result();
  expect(result.stopReason).toBe('aborted');
  expect(send).toHaveBeenCalledTimes(1);
});
it.each(['open', 'next'])(
  'releases a non-cooperative auxiliary request on abort during %s',
  async (phase) => {
    const abort = new AbortController();
    const release = vi.fn();
    const send = withLLMStreamTimeouts(
      () =>
        phase === 'open'
          ? new Promise(() => {})
          : {
              [Symbol.asyncIterator]: () => ({
                next: () => new Promise(() => {}),
                return: async () => {
                  release();
                  return { done: true, value: undefined };
                },
              }),
              result: () => new Promise(() => {}),
            },
      { firstEventTimeoutMs: 0, idleTimeoutMs: 0 },
    );
    const pending = send(model, context, { signal: abort.signal });
    if (phase === 'open') abort.abort();
    const source = await pending;
    const next = source[Symbol.asyncIterator]().next();
    abort.abort();
    expect((await next).value).toMatchObject({ type: 'error', reason: 'aborted' });
    expect((await source.result()).stopReason).toBe('aborted');
    if (phase === 'next') expect(release).toHaveBeenCalledTimes(1);
  },
);

it('reports each actual send to the originating turn when the provider rejects media', async () => {
  const reports: unknown[] = [];
  const channelName = channel('nisyro.agent.turn.report');
  const receive = (record: unknown) => {
    reports.push(record);
  };
  const spy = vi.spyOn(auditWriter, 'write').mockReturnValue(true);
  const sessionId = 'media-accounting';
  const turnId = 'one';
  let active = turnId;
  const scope = new TraceScope(sessionId, () => active);
  const off = observeTurn(
    { subscribe: () => () => {} },
    { sessionId, turnId, source: 'direct', readOnly: false },
  );
  channelName.subscribe(receive);
  try {
    const sent: string[][] = [];
    const run = guardStream(
      (_model, request) => {
        sent.push(images(request));
        if (sent.length === 3) active = 'following';
        return outcome(sent.length <= 2 ? reject : undefined);
      },
      vi.fn(),
      undefined,
      undefined,
      scope,
    );
    const reply = await (await run(model, context)).result();
    off({ status: 'completed' });
    expect(reply.stopReason).toBe('stop');
    expect(sent).toEqual([['old', 'new'], ['old'], []]);
    expect(reports).toMatchObject([
      {
        turnId,
        attempts: {
          main: {
            sent: 3,
            settled: 3,
            failed: 2,
            completed: 1,
            usage: { input: 46 },
            discardedUsage: { input: 34 },
            media: { scheduled: 2, resent: 2, recovered: 1, omitted: 3 },
          },
          compaction: { sent: 0 },
        },
      },
    ]);
    expect(spy).toHaveBeenCalledTimes(3);
    expect(spy.mock.calls.at(-1)?.[0]).toMatchObject({ correlation: { sessionId, turnId } });
  } finally {
    off({ status: 'failed' });
    channelName.unsubscribe(receive);
    spy.mockRestore();
  }
});
