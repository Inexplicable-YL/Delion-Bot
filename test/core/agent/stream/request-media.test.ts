import { expect, it, vi } from 'vitest';
import type { ImageContent, Message, Model } from '@earendil-works/pi-ai';
import { planRequestMedia } from '../../../../src/core/agent/stream/request-media-plan';
import { requestMedia } from '../../../../src/core/agent/stream/request-media';

const model = {
  id: 'vision',
  provider: 'test',
  api: 'openai-completions',
  input: ['text', 'image'],
} as unknown as Model<'openai-completions'>;

function image(width: number, height: number): ImageContent {
  const bytes = Buffer.alloc(24);
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(bytes);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return { type: 'image', mimeType: 'image/png', data: bytes.toString('base64') };
}

it('plans recent user attachments ahead of older tool screenshots', () => {
  const messages: Message[] = [
    {
      role: 'user',
      content: [image(800, 600)],
      timestamp: 1,
    },
    {
      role: 'toolResult',
      toolCallId: 'a',
      toolName: 'read',
      isError: false,
      content: [image(800, 600)],
      timestamp: 2,
    },
    {
      role: 'user',
      content: [{ type: 'text', text: 'see this' }, image(800, 600)],
      timestamp: 3,
    },
  ];
  const plan = planRequestMedia(messages, model);
  expect(plan.total).toBe(3);
  expect(plan.groups.map((group) => group.candidates.length)).toEqual([1, 1, 1]);
  expect(plan.projected[2]).toMatchObject({
    content: [
      { type: 'text', text: 'see this' },
      { type: 'text', text: '[Image omitted due to model request limits]' },
    ],
  });
  const limited = planRequestMedia(
    messages,
    {
      ...model,
      inputLimits: { images: { maxPerRequest: 2, maxPerMessage: 1, resize: { maxWidth: 640 } } },
    },
    'reduce',
  );
  expect(limited.remaining).toBe(2);
  expect(limited.maxPerMessage).toBe(1);
  expect(limited.resize).toEqual({ maxWidth: 640 });
  expect(limited.bytes).toBeLessThan(plan.bytes);
});

it('replaces extreme aspect ratios and reports resize failures separately from budget skips', async () => {
  const extreme = {
    role: 'user',
    content: [image(4000, 10)],
    timestamp: 1,
  } satisfies Message;
  const plan = planRequestMedia([extreme], model);
  expect(plan.invalid).toBe(1);
  expect(plan.groups).toEqual([]);
  expect(plan.projected[0]!.content).toEqual([
    { type: 'text', text: '[Image omitted due to unsupported dimensions: 4000x10]' },
  ]);
  const normal: Message = {
    role: 'user',
    content: [image(800, 600)],
    timestamp: 1,
  };
  const result = await requestMedia(
    [normal],
    { ...model, inputLimits: { images: { resize: { maxWidth: 100 } } } },
    vi.fn(async () => null) as never,
    new AbortController().signal,
  );
  expect(result.count).toBe(0);
  expect(result.stats).toMatchObject({ total: 1, omitted: 1, failed: 1, overBudget: 0 });
});
