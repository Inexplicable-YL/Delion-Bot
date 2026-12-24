import { expect, it } from 'vitest';
import {
  imageBytes,
  imagePricing,
  imageTokens,
} from '../../../../src/core/agent/context/image-tokens';

function image(width: number, height: number) {
  const bytes = Buffer.alloc(24);
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(bytes);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return { type: 'image' as const, mimeType: 'image/png', data: bytes.toString('base64') };
}

it('prices images after model-declared input resizing and stays within the visual token cap', () => {
  const screenshot = image(1920, 1080);
  const original = imageTokens(screenshot)!;
  const resized = imageTokens(screenshot, { maxWidth: 800, maxHeight: 600 })!;
  expect(resized).toBeLessThan(original);
  expect(imageTokens(image(2576, 2576))).toBe(4761);
});

it('uses the same dimension rounding as provider image resizing', () => {
  expect(imageTokens(image(1000, 1016), { maxWidth: 800 })).toBe(870);
  expect(imageTokens(image(1000, 1016), { maxHeight: 800 })).toBe(841);
});

it('prices MiniMax-M images with the provider long-side and short-side scaling rules', () => {
  const model = { id: 'MiniMax-M2.5', provider: 'custom' };
  expect(imageTokens(image(4000, 1000), undefined, model)).toBe(1296);
  expect(imageTokens(image(100, 100), undefined, model)).toBe(16);
  expect(imageTokens(image(1920, 1080), { maxWidth: 800 }, model)).toBe(
    imageTokens(image(1920, 1080), undefined, { name: 'minimax-m2' }),
  );
  const broken = { type: 'image' as const, mimeType: 'image/png', data: 'AAAA' };
  expect(imageTokens(broken, undefined, model)).toBe(5184);
  expect(imageTokens(broken, undefined, { id: 'claude-sonnet' })).toBeUndefined();
});

it('reports visual pricing details, resized dimensions, and image byte size', () => {
  const screenshot = image(1920, 1080);
  expect(imageBytes(screenshot.data)).toBe(24);
  expect(imageBytes('AAAA')).toBe(3);
  expect(imagePricing(screenshot)).toMatchObject({
    bytes: 24,
    width: 1920,
    height: 1080,
    pixels: 1920 * 1080,
    resizedWidth: 1920,
    resizedHeight: 1080,
    method: 'patch',
    fallback: false,
    capped: false,
  });
  expect(imagePricing(screenshot, { maxWidth: 800 })).toMatchObject({
    resizedWidth: 800,
    resizedHeight: 450,
    method: 'patch',
  });
  expect(imagePricing(image(4000, 1000), undefined, { id: 'MiniMax-M2.5' })).toMatchObject({
    tokens: 1296,
    pixels: 4_000_000,
    method: 'minimax-m',
    fallback: false,
  });
  expect(imagePricing(screenshot, undefined, { id: 'MiniMax-M2.5' }).capped).toBe(false);
  const broken = { type: 'image' as const, mimeType: 'image/png', data: 'AAAA' };
  expect(imagePricing(broken)).toMatchObject({
    bytes: 3,
    method: 'unavailable',
    fallback: true,
    capped: false,
  });
});
