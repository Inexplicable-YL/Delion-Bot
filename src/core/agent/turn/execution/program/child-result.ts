import { types } from 'node:util';
import type { ImageContent, JsonValue } from '@earendil-works/pi-ai';
import { validateToolArguments } from '../value';
export type ChildProblem =
  'identity' | 'body' | 'content' | 'image' | 'structured' | 'size' | 'duration';
export class InvalidChildResult extends Error {
  constructor(readonly kind: ChildProblem) {
    super('Invalid nested tool result: ' + kind + '. Check the operation before retrying.');
    this.name = 'InvalidChildResult';
  }
}
function invalid(kind: ChildProblem): never {
  throw new InvalidChildResult(kind);
}
function record(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || types.isProxy(value) || Array.isArray(value))
    return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype;
}
function get(value: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor) return;
  if (!('value' in descriptor)) return invalid('body');
  return descriptor.value;
}
function identifier(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048 || !value.trim() || /\p{Cc}/u.test(value))
    invalid('identity');
  return value;
}
interface ChildContent {
  text: string;
  blocks: ImageContent[];
  parts: string[];
  structured?: JsonValue;
  bytes: number;
  terminate: boolean;
  details: unknown;
}
const maxResultBytes = 32 * 1024 * 1024;
function image(value: object, remaining: number): ImageContent {
  const mimeType = get(value, 'mimeType');
  const data = get(value, 'data');
  if (
    typeof data !== 'string' ||
    !data.length ||
    typeof mimeType !== 'string' ||
    mimeType.length > 256 ||
    !/^image\/[a-z0-9.+-]+$/i.test(mimeType)
  )
    invalid('image');
  if (data.length > remaining) invalid('size');
  return { type: 'image', mimeType, data };
}
function content(input: unknown): ChildContent {
  if (!record(input)) invalid('body');
  const blocks = get(input, 'content');
  if (
    !Array.isArray(blocks) ||
    types.isProxy(blocks) ||
    blocks.length > 16384 ||
    Object.getPrototypeOf(blocks) !== Array.prototype
  )
    invalid('content');
  let bytes = 0;
  const parts: string[] = [];
  const images: ImageContent[] = [];
  for (let index = 0; index < blocks.length; index++) {
    const block = get(blocks, String(index));
    if (!record(block)) invalid('content');
    const type = get(block, 'type');
    if (type === 'text') {
      const text = get(block, 'text');
      if (typeof text !== 'string') invalid('content');
      bytes += Buffer.byteLength(text) + (parts.length ? 1 : 0);
      parts.push(text);
    } else if (type === 'image') {
      const copied = image(block, maxResultBytes - bytes);
      bytes += Buffer.byteLength(copied.data);
      images.push(copied);
    } else invalid('content');
    if (bytes > maxResultBytes) invalid('size');
  }
  const structured = get(input, 'structuredContent');
  if (structured !== undefined) {
    const check = validateToolArguments(
      { data: structured },
      { bytes: maxResultBytes, depth: 128, nodes: 500000, maxKeys: 65536 },
    );
    if (!check.valid) invalid(check.issue === 'bytes' ? 'size' : 'structured');
    bytes += check.bytes;
    if (bytes > maxResultBytes) invalid('size');
  }
  const terminate = get(input, 'terminate');
  if (terminate !== undefined && typeof terminate !== 'boolean') invalid('body');
  return {
    text: parts.join('\n'),
    parts,
    blocks: images,
    structured: structured === undefined ? undefined : (structuredClone(structured) as JsonValue),
    details: get(input, 'details'),
    terminate: terminate === true,
    bytes,
  };
}
export function inspectChildResult(value: unknown, expected: string) {
  if (!record(value)) invalid('body');
  const call = get(value, 'toolCall');
  if (!record(call)) invalid('identity');
  const id = identifier(get(call, 'id'));
  const name = get(call, 'name');
  if (name !== undefined && name !== expected) invalid('identity');
  const isError = get(value, 'isError');
  if (typeof isError !== 'boolean') invalid('body');
  const durationMs = get(value, 'durationMs');
  if (
    durationMs !== undefined &&
    (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0)
  )
    invalid('duration');
  const result = content(get(value, 'result'));
  return { id, isError, durationMs, ...result };
}
export function childValue(result: ReturnType<typeof inspectChildResult>, name: string) {
  const { isError, text, parts, blocks } = result;
  let structured = result.structured;
  const first = blocks[0];
  if (first && !isError && (name === 'read' || (!text && structured === undefined)))
    structured = { type: first.type, mimeType: first.mimeType, note: text };
  const value = !isError && structured !== undefined ? JSON.stringify(structured) : text;
  const accompanyingText =
    result.structured === undefined ? '' : parts.filter((part) => part !== value).join('\n');
  let data: unknown = structured;
  if (structured === undefined) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  return { data, value, accompanyingText };
}
