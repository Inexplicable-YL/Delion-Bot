import { imageDimensionsFromBytes } from '../context/image-tokens';

export const IMAGE_DECODE_DEFER_REASONS = [
  'image_too_large_to_decode',
  'image_decode_busy',
  'memory_pressure',
] as const;

export type ImageDecodeDeferReason = (typeof IMAGE_DECODE_DEFER_REASONS)[number];

export const IMAGE_DECODE_SKIP_REASONS = [
  ...IMAGE_DECODE_DEFER_REASONS,
  'max_images_per_input',
] as const;

export type ImageDecodeSkipReason = (typeof IMAGE_DECODE_SKIP_REASONS)[number];

export interface ImageDecodeDeferral {
  readonly deferred: ImageDecodeDeferReason;
  readonly width?: number;
  readonly height?: number;
}

export interface ImageDecodeLease {
  release(): void;
}

export interface ImageDecodeLimits {
  readonly maxSourceBytes: number;
  readonly maxPixels: number;
  readonly maxConcurrent: number;
  readonly memoryBudgetBytes: number;
  readonly queueTimeoutMs: number;
  readonly maxImagesPerInput: number;
  readonly underMemoryPressure?: () => boolean | Promise<boolean>;
}

export interface ImageDecodeStats {
  readonly active: number;
  readonly queued: number;
  readonly decoded: number;
  readonly deferred: Readonly<Record<ImageDecodeSkipReason, number>>;
}

const BYTES_PER_PIXEL = 20;
const DECODE_OVERHEAD_BYTES = 64 * 1024 * 1024;
const PRESSURE_EXEMPT_PIXELS = 4_000_000;

export const DEFAULT_IMAGE_DECODE_LIMITS: ImageDecodeLimits = {
  maxSourceBytes: 64 * 1024 * 1024,
  maxPixels: 48_000_000,
  maxConcurrent: 4,
  memoryBudgetBytes: 1024 * 1024 * 1024,
  queueTimeoutMs: 5_000,
  maxImagesPerInput: 0,
};

let limits: ImageDecodeLimits = DEFAULT_IMAGE_DECODE_LIMITS;
let active = 0;
let activeBytes = 0;
let activeExclusive = 0;
let decoded = 0;

interface Waiter {
  readonly weight: number;
  readonly exclusive: boolean;
  readonly grant: () => void;
}

const queue: Waiter[] = [];
const skipped = Object.fromEntries(
  IMAGE_DECODE_SKIP_REASONS.map((reason) => [reason, 0]),
) as Record<ImageDecodeSkipReason, number>;

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

export function configureImageDecoding(next: Partial<ImageDecodeLimits>): void {
  limits = {
    maxSourceBytes: count(next.maxSourceBytes),
    maxPixels: count(next.maxPixels),
    maxConcurrent: count(next.maxConcurrent),
    memoryBudgetBytes: count(next.memoryBudgetBytes),
    queueTimeoutMs: count(next.queueTimeoutMs),
    maxImagesPerInput: count(next.maxImagesPerInput),
    ...(next.underMemoryPressure ? { underMemoryPressure: next.underMemoryPressure } : {}),
  };
  pump();
}

export function imageDecodeLimits(): ImageDecodeLimits {
  return limits;
}

export function imageDecodeStats(): ImageDecodeStats {
  return { active, queued: queue.length, decoded, deferred: { ...skipped } };
}

export function resetImageDecodeStats(): void {
  decoded = 0;
  for (const reason of IMAGE_DECODE_SKIP_REASONS) skipped[reason] = 0;
}

export function recordImageDecodeSkipped(reason: ImageDecodeSkipReason, images = 1): void {
  if (images > 0) skipped[reason] += images;
}

export function isImageDecodeDeferral(value: unknown): value is ImageDecodeDeferral {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { deferred?: unknown }).deferred === 'string' &&
    IMAGE_DECODE_DEFER_REASONS.includes((value as { deferred: ImageDecodeDeferReason }).deferred)
  );
}

function defer(
  reason: ImageDecodeDeferReason,
  size: { width: number; height: number } | undefined,
): ImageDecodeDeferral {
  skipped[reason]++;
  return {
    deferred: reason,
    ...(size && { width: size.width, height: size.height }),
  };
}

async function pressured(probe: () => boolean | Promise<boolean>): Promise<boolean> {
  try {
    return await probe();
  } catch {
    return false;
  }
}

function start(weight: number, exclusive: boolean): ImageDecodeLease {
  active++;
  activeBytes += weight;
  if (exclusive) activeExclusive++;
  decoded++;
  let released = false;
  return {
    release() {
      if (released) return;
      released = true;
      active--;
      activeBytes -= weight;
      if (exclusive) activeExclusive--;
      pump();
    },
  };
}

function admits(waiter: Waiter): boolean {
  if (active === 0) return true;
  if (waiter.exclusive || activeExclusive > 0) return false;
  return (
    (limits.maxConcurrent <= 0 || active < limits.maxConcurrent) &&
    (limits.memoryBudgetBytes <= 0 || activeBytes + waiter.weight <= limits.memoryBudgetBytes)
  );
}

function pump(): void {
  for (let next = queue[0]; next && admits(next); next = queue[0]) {
    queue.shift();
    next.grant();
  }
}

export async function acquireImageDecode(
  bytes: Uint8Array,
  signal?: AbortSignal,
): Promise<ImageDecodeLease | ImageDecodeDeferral> {
  signal?.throwIfAborted();
  const current = limits;
  const size = imageDimensionsFromBytes(bytes);
  const pixels = size && size.width > 0 && size.height > 0 ? size.width * size.height : undefined;
  const budget = current.memoryBudgetBytes;
  const weight = pixels === undefined ? budget : pixels * BYTES_PER_PIXEL + DECODE_OVERHEAD_BYTES;
  const exclusive = pixels === undefined;
  if (
    (current.maxSourceBytes > 0 && bytes.byteLength > current.maxSourceBytes) ||
    (pixels !== undefined && current.maxPixels > 0 && pixels > current.maxPixels) ||
    (pixels !== undefined && budget > 0 && weight > budget)
  )
    return defer('image_too_large_to_decode', size);
  if (
    current.underMemoryPressure &&
    (pixels === undefined || pixels > PRESSURE_EXEMPT_PIXELS) &&
    (await pressured(current.underMemoryPressure))
  )
    return defer('memory_pressure', size);
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    };
    const abort = () => {
      const index = queue.indexOf(waiter);
      if (index >= 0) queue.splice(index, 1);
      cleanup();
      reject(signal!.reason);
      pump();
    };
    const waiter: Waiter = {
      weight,
      exclusive,
      grant: () => {
        cleanup();
        resolve(start(weight, exclusive));
      },
    };
    queue.push(waiter);
    pump();
    if (!queue.includes(waiter) || current.queueTimeoutMs <= 0) return;
    if (signal?.aborted) return abort();
    signal?.addEventListener('abort', abort, { once: true });
    timer = setTimeout(() => {
      const index = queue.indexOf(waiter);
      if (index < 0) return;
      queue.splice(index, 1);
      cleanup();
      resolve(defer('image_decode_busy', size));
      pump();
    }, current.queueTimeoutMs);
    timer.unref?.();
  });
}
