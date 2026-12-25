import { createHash } from 'node:crypto';
import { types } from 'node:util';
const edge = 32768;
const maxKeys = 1024;
const maxDepth = 24;
const maxValues = 16384;
const maxBytes = 4 * 1024 * 1024;
export function evidenceKey(value: unknown) {
  const hash = createHash('sha256');
  let count = 0;
  let bytes = 0;
  let remainingText = 32 * 1024 * 1024;
  const path = new Set<object>();
  function token(text: string) {
    bytes += text.length;
    if (bytes > maxBytes) return false;
    hash.update(text);
    return true;
  }
  function string(text: string) {
    remainingText -= text.length;
    if (remainingText < 0) return false;
    if (!token('s' + text.length + ':')) return false;
    if (text.length <= edge * 2) return token(text);
    return (
      token(text.slice(0, edge)) &&
      token(createHash('sha256').update(text.slice(edge, -edge)).digest('hex')) &&
      token(text.slice(-edge))
    );
  }
  function visit(item: unknown, depth: number): boolean {
    if (++count > maxValues || depth > maxDepth) return false;
    if (item === null) return token('n');
    if (typeof item === 'string') return string(item);
    if (typeof item === 'boolean') return token(item ? 't' : 'f');
    if (typeof item === 'number') return Number.isFinite(item) && token('d' + String(item) + ';');
    if (item === undefined) return token('u');
    if (typeof item !== 'object' || path.has(item) || types.isProxy(item)) return false;
    const array = Array.isArray(item);
    if (
      !array &&
      Object.getPrototypeOf(item) !== Object.prototype &&
      Object.getPrototypeOf(item) !== null
    )
      return false;
    if (array && item.length > maxValues - count) return false;
    path.add(item);
    const keys = Object.keys(item);
    if ((array && keys.length !== item.length) || (!array && keys.length > maxKeys)) return false;
    if (!array) keys.sort();
    if (!token(array ? '[' : '{')) return false;
    for (const [index, key] of keys.entries()) {
      if (array && key !== String(index)) return false;
      const descriptor = Object.getOwnPropertyDescriptor(item, key);
      if (!descriptor || !('value' in descriptor)) return false;
      if (!array && !string(key)) return false;
      if (!visit(descriptor.value, depth + 1)) return false;
    }
    path.delete(item);
    return token(array ? ']' : '}');
  }
  try {
    return visit(value, 0) ? hash.digest('hex') : undefined;
  } catch {
    return;
  }
}
export interface ContentPart {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
}
export function contentEvidence(content: readonly ContentPart[]) {
  if (content.length > 1024) return;
  const parts: string[] = [];
  let remaining = 32 * 1024 * 1024;
  for (const part of content) {
    let value: unknown;
    if (part.type === 'text' && typeof part.text === 'string') value = ['text', part.text];
    else if (part.type === 'image' && typeof part.data === 'string')
      value = ['image', part.mimeType, part.data];
    else return;
    remaining -= (part.text?.length ?? 0) + (part.data?.length ?? 0);
    if (remaining < 0) return;
    const digest = evidenceKey(value);
    if (!digest) return;
    parts.push(digest);
  }
  return evidenceKey(parts);
}
