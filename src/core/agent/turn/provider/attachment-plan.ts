import { hash } from 'node:crypto';
import { objectNode } from '../assembly/schema-cost';
export interface Attachment {
  data: string;
  mime: string;
  key: string;
}
interface Location {
  part: Record<string, unknown>;
  owner: unknown[];
  index: number;
  key: string;
}
const maxInlineBytes = 32 * 1024 * 1024;
const maxParts = 32768;
const maxUploads = 24;
const maxOccurrences = 256;
const maxEncodedLength = 12 * 1024 * 1024;
function decodeImage(source: Record<string, unknown>): Attachment | undefined {
  const { data, media_type: mime } = source;
  if (
    typeof data !== 'string' ||
    typeof mime !== 'string' ||
    !/^image\/(png|jpeg|webp|gif)$/.test(mime) ||
    !data.length ||
    data.length > maxEncodedLength ||
    data.length % 4 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(data)
  )
    return;
  const key = hash('sha256', mime + ':' + data);
  return { key, data, mime };
}
export function attachmentPlan(payload: unknown) {
  if (
    !objectNode(payload) ||
    !Array.isArray(payload.messages) ||
    payload.messages.length > maxParts
  )
    return;
  const messages: unknown[] = payload.messages.slice();
  const pending = new Map<string, Attachment>();
  const locations: Location[] = [];
  let bytes = 0;
  let remaining = maxParts;
  function visit(items: unknown[], insideTool: boolean): boolean {
    remaining -= items.length;
    if (remaining < 0) return false;
    for (const [index, part] of items.entries()) {
      if (!objectNode(part)) continue;
      if (part.type === 'tool_result' && !insideTool && Array.isArray(part.content)) {
        if (part.content.length > remaining) return false;
        const content: unknown[] = part.content.slice();
        if (!visit(content, true)) return false;
        items[index] = { ...part, content };
        continue;
      }
      if (part.type !== 'image' || !objectNode(part.source) || part.source.type !== 'base64')
        continue;
      if (locations.length >= maxOccurrences || typeof part.source.data !== 'string') return false;
      bytes += part.source.data.length;
      if (bytes > maxInlineBytes) return false;
      const attachment = decodeImage(part.source);
      if (!attachment) return false;
      pending.set(attachment.key, attachment);
      if (pending.size > maxUploads) return false;
      locations.push({ part, owner: items, index, key: attachment.key });
    }
    return true;
  }
  for (const [index, message] of messages.entries()) {
    if (!objectNode(message) || message.role !== 'user' || !Array.isArray(message.content))
      continue;
    if (message.content.length > remaining) return;
    const content: unknown[] = message.content.slice();
    if (!visit(content, false)) return;
    messages[index] = { ...message, content };
  }
  if (!pending.size) return;
  const envelope = { ...payload, messages };
  return {
    attachments: Array.from(pending.values()),
    occurrences: locations.length,
    bytes,
    publish(references: ReadonlyMap<string, string>) {
      if (!locations.every((location) => references.has(location.key))) return;
      for (const location of locations) {
        const { part, owner, index, key } = location;
        owner[index] = { ...part, source: { type: 'url', url: references.get(key) } };
      }
      return envelope;
    },
  };
}
