import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { getCurrentSystemMessage } from '@earendil-works/pi-ai';
import { estimateTokens } from '@earendil-works/pi-coding-agent';
import { expect, it } from 'vitest';
import { preloadPi } from '../../../../src/core/agent/session/store';
import { mediaCosts, mediaSummary } from '../../../../src/core/agent/context/report/messages';
import { inspectProjection } from '../../../../src/core/agent/context/report/projection';

function image(width: number, height: number) {
  const bytes = Buffer.alloc(24);
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(bytes);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return { type: 'image' as const, mimeType: 'image/png', data: bytes.toString('base64') };
}

const broken = { type: 'image' as const, mimeType: 'image/png', data: 'AAAA' };

it('summarizes image bytes, dimensions, pricing fallbacks, and the largest image', () => {
  const messages = [
    { role: 'user', content: [{ type: 'text', text: 'look' }, image(1000, 1016)], timestamp: 1 },
    {
      role: 'toolResult',
      toolName: 'read',
      toolCallId: 'call-1',
      content: [broken, image(1000, 1016)],
      timestamp: 2,
    },
  ] as AgentMessage[];
  const rows = mediaCosts(messages, () => 99, undefined, { maxWidth: 800 }, { id: 'claude-test' });
  expect(rows[0]).toMatchObject({
    role: 'user',
    bytes: 24,
    width: 1000,
    height: 1016,
    pixels: 1_016_000,
    resizedWidth: 800,
    resizedHeight: 813,
    method: 'patch',
    tokens: 870,
  });
  expect(rows[1]).toMatchObject({
    role: 'toolResult',
    tool: 'read',
    bytes: 3,
    method: 'unavailable',
    pricingFallback: true,
    fallback: true,
    tokens: 99,
  });
  expect(rows[2]).toMatchObject({ bytes: 24, tokens: 870 });
  expect(mediaSummary(rows)).toEqual({
    images: 3,
    tokens: 1839,
    bytes: 51,
    pixels: 2_032_000,
    measured: 2,
    estimateFallbacks: 1,
    pricingFallbacks: 1,
    roles: { user: 1, toolResult: 2 },
    mimeTypes: { 'image/png': 3 },
    averageTokens: 613,
    largest: {
      position: 0,
      block: 1,
      mime: 'image/png',
      tokens: 870,
      bytes: 24,
      width: 1000,
      height: 1016,
    },
  });
});

it('includes media totals in the media report view and context snapshot', async () => {
  await preloadPi();
  const model = { id: 'one', provider: 'local', contextWindow: 32000, maxTokens: 4096 };
  const history = [{ role: 'user', content: [image(1000, 1016)], timestamp: 1 }] as AgentMessage[];
  const media = JSON.parse(
    inspectProjection(
      { context: 'media' },
      [],
      history,
      model,
      estimateTokens,
      getCurrentSystemMessage,
    ).content[0]!.text,
  );
  expect(media).toMatchObject({
    context: 'media',
    total: 1,
    media: { images: 1, tokens: media.media.tokens, bytes: 24, pixels: 1_016_000 },
  });
  expect(media.media.tokens).toBeGreaterThan(0);
  expect(media.items[0]).toMatchObject({
    width: 1000,
    height: 1016,
    bytes: 24,
    method: 'patch',
  });
  const snapshot = JSON.parse(
    inspectProjection(
      { context: 'snapshot' },
      [],
      history,
      model,
      estimateTokens,
      getCurrentSystemMessage,
    ).content[0]!.text,
  );
  expect(snapshot.media).toMatchObject({
    images: 1,
    tokens: media.media.tokens,
    bytes: 24,
    pixels: 1_016_000,
  });
});
