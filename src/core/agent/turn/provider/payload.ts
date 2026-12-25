import { hash } from 'node:crypto';
import type { Api, Model } from '@earendil-works/pi-ai';
import { objectNode } from '../assembly/schema-cost';
export interface FileTransport {
  provider: string;
  origin: string;
  endpoint: string;
  referenceScheme: string;
  ttlSeconds: number;
  headers: Record<string, string>;
  fetch?: typeof fetch;
}
function permitted(settings: FileTransport, model: Model<Api>) {
  if (
    model.api !== 'anthropic-messages' ||
    model.provider !== settings.provider ||
    !Number.isFinite(settings.ttlSeconds) ||
    settings.ttlSeconds <= 0 ||
    !/^file:\/\/$/.test(settings.referenceScheme)
  )
    return false;
  try {
    const route = new URL(model.baseUrl);
    const target = new URL(settings.endpoint);
    return (
      target.protocol === 'https:' &&
      !target.username &&
      !target.password &&
      !target.hash &&
      route.origin === target.origin &&
      target.origin === settings.origin
    );
  } catch {
    return false;
  }
}
interface Attachment {
  data: string;
  mime: string;
  key: string;
}
function attachment(part: unknown): Attachment | undefined {
  if (
    !objectNode(part) ||
    part.type !== 'image' ||
    !objectNode(part.source) ||
    part.source.type !== 'base64'
  )
    return;
  const { data, media_type: mime } = part.source;
  if (
    typeof data !== 'string' ||
    typeof mime !== 'string' ||
    !/^image\/(png|jpeg|webp|gif)$/.test(mime) ||
    !data.length ||
    data.length > 12 * 1024 * 1024 ||
    data.length % 4 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(data)
  )
    return;
  return { data, mime, key: hash('sha256', mime + ':' + data) };
}
async function upload(config: FileTransport, item: Attachment, signal: AbortSignal) {
  signal.throwIfAborted();
  const body = new FormData();
  body.set(
    'file',
    new Blob([Uint8Array.from(Buffer.from(item.data, 'base64'))], { type: item.mime }),
    'attachment.' + item.mime.slice(6),
  );
  body.set('purpose', 'vision');
  const response = await (config.fetch ?? fetch)(config.endpoint, {
    method: 'POST',
    redirect: 'error',
    body,
    headers: config.headers,
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    return;
  }
  const reader = response.body.getReader();
  let bytes = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.length;
      if (bytes > 65536) {
        await reader.cancel();
        return;
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  const result: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!objectNode(result)) return;
  if (objectNode(result.base_resp) && result.base_resp.status_code !== 0) return;
  const id = objectNode(result.file) ? result.file.file_id : result.id;
  if (typeof id === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(id))
    return config.referenceScheme + id;
}
export class RequestPayload {
  private cache = new Map<string, { url: string; until: number }>();
  constructor(private config?: FileTransport) {}
  async patch(model: Model<Api>, payload: unknown, signal: AbortSignal) {
    signal.throwIfAborted();
    const config = this.config;
    if (
      !config ||
      !permitted(config, model) ||
      !objectNode(payload) ||
      !Array.isArray(payload.messages)
    )
      return;
    const messages = payload.messages.slice();
    const pending = new Map<string, Attachment>();
    const locations: {
      owner: unknown[];
      index: number;
      key: string;
      part: Record<string, unknown>;
    }[] = [];
    function scan(items: unknown[], nested: boolean) {
      return items.map((part, index) => {
        if (!objectNode(part)) return part;
        if (!nested && part.type === 'tool_result' && Array.isArray(part.content)) {
          const content: unknown[] = part.content.slice();
          collect(content, true);
          return { ...part, content };
        }
        const item = attachment(part);
        if (item) {
          pending.set(item.key, item);
          locations.push({ owner: items, index, key: item.key, part });
        }
        return part;
      });
    }
    function collect(items: unknown[], nested: boolean) {
      const copies = scan(items, nested);
      copies.forEach((value, index) => {
        items[index] = value;
      });
    }
    for (const [i, message] of messages.entries()) {
      if (!objectNode(message) || message.role !== 'user' || !Array.isArray(message.content))
        continue;
      const content = message.content.slice();
      collect(content, false);
      messages[i] = { ...message, content };
    }
    if (!pending.size || pending.size > 24) return;
    const resolved = new Map<string, string>();
    for (const item of pending.values()) {
      signal.throwIfAborted();
      const existing = this.cache.get(item.key);
      if (existing && existing.until > Date.now()) {
        resolved.set(item.key, existing.url);
        continue;
      }
      try {
        const url = await upload(config, item, signal);
        signal.throwIfAborted();
        if (!url) return;
        resolved.set(item.key, url);
        this.cache.set(item.key, {
          url,
          until: Date.now() + Math.min(3600, config.ttlSeconds) * 900,
        });
        if (this.cache.size > 128) this.cache.delete(this.cache.keys().next().value!);
      } catch {
        signal.throwIfAborted();
        return;
      }
    }
    for (const loc of locations)
      loc.owner[loc.index] = { ...loc.part, source: { type: 'url', url: resolved.get(loc.key) } };
    return { ...payload, messages };
  }
}
