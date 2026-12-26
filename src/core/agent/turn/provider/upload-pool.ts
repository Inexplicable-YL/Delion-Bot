import type { FileRoute } from './file-route';
import type { Attachment } from './attachment-plan';
import { upload } from './file-upload';
import { waitFor } from './source';
interface Flight {
  controller: AbortController;
  listeners: number;
  result: Promise<string | undefined>;
}
interface Entry {
  url: string;
  expires: number;
}
const maxActive = 3;
const maxWaiting = 48;
const maxStored = 128;
class UploadSlots {
  private active = 0;
  private readonly waiting = new Set<() => void>();
  private next() {
    if (this.active >= maxActive) return;
    for (const start of this.waiting) {
      this.waiting.delete(start);
      start();
      return;
    }
  }
  private acquire(signal: AbortSignal) {
    signal.throwIfAborted();
    if (this.active < maxActive) {
      this.active++;
      return Promise.resolve(true);
    }
    if (this.waiting.size >= maxWaiting) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const begin = () => {
        signal.removeEventListener('abort', cancel);
        this.active++;
        resolve(true);
      };
      const cancel = () => {
        this.waiting.delete(begin);
        resolve(false);
      };
      this.waiting.add(begin);
      signal.addEventListener('abort', cancel, { once: true });
    });
  }
  async run(task: () => Promise<string | undefined>, signal: AbortSignal) {
    if (!(await this.acquire(signal))) return;
    try {
      signal.throwIfAborted();
      return await task();
    } finally {
      this.active--;
      this.next();
    }
  }
}
export class UploadPool {
  private readonly slots = new UploadSlots();
  private readonly flights = new Map<string, Flight>();
  private readonly cache = new Map<string, Entry>();
  evict(scope: string, key: string, url: string) {
    const id = scope + ':' + key;
    if (this.cache.get(id)?.url !== url) return false;
    return this.cache.delete(id);
  }
  private cached(key: string) {
    const found = this.cache.get(key);
    if (!found) return;
    this.cache.delete(key);
    if (found.expires <= performance.now()) return;
    this.cache.set(key, found);
    return found.url;
  }
  private store(key: string, entry: Entry) {
    if (entry.expires <= performance.now()) return;
    this.cache.set(key, entry);
    while (this.cache.size > maxStored) {
      const oldest = this.cache.keys().next();
      if (oldest.done) break;
      this.cache.delete(oldest.value);
    }
  }
  private launch(key: string, route: FileRoute, item: Attachment) {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    const result = this.slots
      .run(async () => {
        const expires = performance.now() + Math.min(route.config.ttlSeconds, 3600) * 900;
        const value = await upload(route.config, item, signal);
        if (!value || signal.aborted) return;
        this.store(key, { url: value, expires });
        return value;
      }, signal)
      .catch(() => undefined)
      .finally(() => {
        if (this.flights.get(key)?.controller === controller) this.flights.delete(key);
      });
    const flight = { controller, listeners: 0, result };
    this.flights.set(key, flight);
    return flight;
  }
  async reference(route: FileRoute, item: Attachment, signal: AbortSignal) {
    signal.throwIfAborted();
    const key = route.scope + ':' + item.key;
    const cached = this.cached(key);
    if (cached) return { url: cached, source: 'cached' as const };
    const existing = this.flights.get(key);
    const flight = existing ?? this.launch(key, route, item);
    flight.listeners++;
    try {
      const url = await waitFor(flight.result, signal);
      signal.throwIfAborted();
      if (url) return { url, source: existing ? ('shared' as const) : ('uploaded' as const) };
    } finally {
      flight.listeners--;
      if (!flight.listeners && this.flights.get(key) === flight) {
        this.flights.delete(key);
        flight.controller.abort();
      }
    }
  }
}
