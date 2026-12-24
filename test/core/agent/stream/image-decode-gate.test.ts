import { afterEach, expect, it, vi } from 'vitest';
import {
  DEFAULT_IMAGE_DECODE_LIMITS,
  acquireImageDecode,
  configureImageDecoding,
  imageDecodeLimits,
  imageDecodeStats,
  isImageDecodeDeferral,
  recordImageDecodeSkipped,
  resetImageDecodeStats,
} from '../../../../src/core/agent/stream/image-decode-gate';

function png(width: number, height: number, bytes = 24) {
  const data = Buffer.alloc(bytes);
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(data);
  data.writeUInt32BE(width, 16);
  data.writeUInt32BE(height, 20);
  return data;
}

afterEach(() => {
  configureImageDecoding(DEFAULT_IMAGE_DECODE_LIMITS);
  resetImageDecodeStats();
  vi.useRealTimers();
});

it('defers images over declared source or memory limits with their dimensions', async () => {
  configureImageDecoding({ ...DEFAULT_IMAGE_DECODE_LIMITS, maxSourceBytes: 20 });
  expect(await acquireImageDecode(png(100, 100))).toEqual({
    deferred: 'image_too_large_to_decode',
    width: 100,
    height: 100,
  });
  configureImageDecoding({ ...DEFAULT_IMAGE_DECODE_LIMITS, memoryBudgetBytes: 128 * 1024 * 1024 });
  expect(await acquireImageDecode(png(2000, 2000))).toEqual({
    deferred: 'image_too_large_to_decode',
    width: 2000,
    height: 2000,
  });
  expect(imageDecodeStats().deferred.image_too_large_to_decode).toBe(2);
});

it('admits a 48-megapixel phone photo under the default limits', async () => {
  const lease = await acquireImageDecode(png(8064, 6048));
  if (isImageDecodeDeferral(lease)) throw new Error('expected lease');
  lease.release();
});

it('admits unknown or large images only under memory pressure exemptions', async () => {
  let pressure = true;
  configureImageDecoding({
    ...DEFAULT_IMAGE_DECODE_LIMITS,
    underMemoryPressure: () => pressure,
  });
  expect(await acquireImageDecode(Buffer.from('not-an-image'))).toEqual({
    deferred: 'memory_pressure',
  });
  expect(await acquireImageDecode(png(2500, 2500))).toEqual({
    deferred: 'memory_pressure',
    width: 2500,
    height: 2500,
  });
  const small = await acquireImageDecode(png(2000, 2000));
  expect(isImageDecodeDeferral(small)).toBe(false);
  if (!isImageDecodeDeferral(small)) small.release();
  pressure = false;
  const large = await acquireImageDecode(png(2500, 2500));
  expect(isImageDecodeDeferral(large)).toBe(false);
  if (!isImageDecodeDeferral(large)) large.release();
  configureImageDecoding({
    ...DEFAULT_IMAGE_DECODE_LIMITS,
    underMemoryPressure: () => {
      throw new Error('probe failed');
    },
  });
  const fallback = await acquireImageDecode(png(2500, 2500));
  expect(isImageDecodeDeferral(fallback)).toBe(false);
  if (!isImageDecodeDeferral(fallback)) fallback.release();
});

it('treats a throwing pressure probe as no pressure', async () => {
  configureImageDecoding({
    ...DEFAULT_IMAGE_DECODE_LIMITS,
    underMemoryPressure: () => {
      throw new Error('probe failed');
    },
  });
  const lease = await acquireImageDecode(png(2500, 2500));
  expect(isImageDecodeDeferral(lease)).toBe(false);
  if (!isImageDecodeDeferral(lease)) lease.release();
});

it('queues concurrent decodes in arrival order and releases memory on idempotent release', async () => {
  configureImageDecoding({ ...DEFAULT_IMAGE_DECODE_LIMITS, maxConcurrent: 1 });
  const first = await acquireImageDecode(png(100, 100));
  if (isImageDecodeDeferral(first)) throw new Error('expected lease');
  const order: string[] = [];
  const waiting = acquireImageDecode(png(100, 100)).then((lease) => {
    order.push('second');
    return lease;
  });
  const third = acquireImageDecode(png(100, 100)).then((lease) => {
    order.push('third');
    return lease;
  });
  expect(imageDecodeStats()).toMatchObject({ active: 1, queued: 2 });
  first.release();
  first.release();
  const second = await waiting;
  expect(order).toEqual(['second']);
  expect(imageDecodeStats()).toMatchObject({ active: 1, queued: 1, decoded: 2 });
  if (isImageDecodeDeferral(second)) throw new Error('expected lease');
  second.release();
  const last = await third;
  expect(order).toEqual(['second', 'third']);
  if (!isImageDecodeDeferral(last)) last.release();
  expect(imageDecodeStats()).toMatchObject({ active: 0, queued: 0, decoded: 3 });
});

it('starts unknown-size decodes alone and keeps waiting images queued', async () => {
  configureImageDecoding(DEFAULT_IMAGE_DECODE_LIMITS);
  const known = await acquireImageDecode(png(100, 100));
  if (isImageDecodeDeferral(known)) throw new Error('expected lease');
  let unknownSettled = false;
  const unknown = acquireImageDecode(Buffer.from('short')).then((result) => {
    unknownSettled = true;
    return result;
  });
  expect(imageDecodeStats()).toMatchObject({ active: 1, queued: 1 });
  known.release();
  const unknownLease = await unknown;
  expect(unknownSettled).toBe(true);
  if (isImageDecodeDeferral(unknownLease)) throw new Error('expected lease');
  expect(imageDecodeStats()).toMatchObject({ active: 1, queued: 0 });
  const after = acquireImageDecode(png(100, 100));
  await vi.waitFor(() => expect(imageDecodeStats().queued).toBe(1));
  unknownLease.release();
  const next = await after;
  if (!isImageDecodeDeferral(next)) next.release();
  expect(imageDecodeStats()).toMatchObject({ active: 0, queued: 0 });
});

it('keeps images waiting until their turn unless cancelled', async () => {
  vi.useFakeTimers();
  configureImageDecoding({ ...DEFAULT_IMAGE_DECODE_LIMITS, maxConcurrent: 1 });
  const first = await acquireImageDecode(png(100, 100));
  if (isImageDecodeDeferral(first)) throw new Error('expected lease');
  const controller = new AbortController();
  const cancelled = acquireImageDecode(png(100, 100), controller.signal);
  const behind = acquireImageDecode(png(100, 100));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(imageDecodeStats().queued).toBe(2);
  controller.abort(new Error('stopped'));
  await expect(cancelled).rejects.toThrow('stopped');
  expect(imageDecodeStats()).toMatchObject({ active: 1, queued: 1 });
  first.release();
  const next = await behind;
  if (isImageDecodeDeferral(next)) throw new Error('expected lease');
  next.release();
  expect(imageDecodeStats()).toMatchObject({ active: 0, queued: 0 });
});

it('counts images skipped before decoding', () => {
  recordImageDecodeSkipped('max_images_per_input', 2);
  expect(imageDecodeStats().deferred.max_images_per_input).toBe(2);
});

it('rejects malformed deferral objects and ignores invalid limits', () => {
  expect(isImageDecodeDeferral({ deferred: 'other' })).toBe(false);
  expect(isImageDecodeDeferral({})).toBe(false);
  configureImageDecoding({ maxConcurrent: -1 });
  expect(imageDecodeLimits().maxConcurrent).toBe(0);
});
