import { createHash } from 'node:crypto';
import type { ImageContent } from '@earendil-works/pi-ai';
import type { resizeImage } from '@earendil-works/pi-coding-agent';
import { acquireImageDecode, isImageDecodeDeferral } from './image-decode-gate';

const cacheBytes = 8 * 1024 * 1024;
const cacheEntries = 32;

type ResizeOptions = NonNullable<Parameters<typeof resizeImage>[2]>;

export class RequestImageCache {
  private readonly images = new Map<string, ImageContent>();
  private bytes = 0;
  private deferrals = 0;

  get deferredCount() {
    return this.deferrals;
  }

  async resize(
    source: ImageContent,
    options: ResizeOptions,
    resize: typeof resizeImage,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    const digest = createHash('sha256').update(source.data).digest('hex');
    const key = JSON.stringify([digest, source.mimeType, options]);
    const cached = this.images.get(key);
    if (cached) {
      this.images.delete(key);
      this.images.set(key, cached);
      return cached;
    }
    const bytes = Buffer.from(source.data, 'base64');
    const lease = await acquireImageDecode(bytes, signal);
    if (isImageDecodeDeferral(lease)) {
      this.deferrals++;
      return;
    }
    let abort: (() => void) | undefined;
    const cancelled = new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason);
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
    });
    let result;
    try {
      result = await Promise.race([resize(bytes, source.mimeType, options), cancelled]);
    } finally {
      if (abort) signal.removeEventListener('abort', abort);
      lease.release();
    }
    signal.throwIfAborted();
    if (!result || result.data.length > (options.maxBytes ?? Infinity)) return;
    const image: ImageContent = { type: 'image', data: result.data, mimeType: result.mimeType };
    if (image.data.length > cacheBytes) return image;
    const existing = this.images.get(key);
    if (existing) return existing;
    while (this.images.size >= cacheEntries || this.bytes + image.data.length > cacheBytes) {
      const [oldest, value] = this.images.entries().next().value!;
      this.images.delete(oldest);
      this.bytes -= value.data.length;
    }
    this.images.set(key, image);
    this.bytes += image.data.length;
    return image;
  }
}
