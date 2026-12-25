import { types } from 'node:util';
export type Fields = Record<string, unknown>;
export function record(value: unknown): value is Fields {
  return !!value && typeof value === 'object' && !types.isProxy(value) && !Array.isArray(value);
}
export function field(input: unknown, key: string): unknown {
  if (!record(input)) return;
  const own = Object.getOwnPropertyDescriptor(input, key);
  if (own && 'value' in own) return own.value;
}
export function string(input: unknown, key: string) {
  const value = field(input, key);
  return typeof value === 'string' ? value : undefined;
}
export function list(input: unknown, key: string) {
  const value = field(input, key);
  if (Array.isArray(value) && !types.isProxy(value)) return value as unknown[];
}
export function index(input: unknown, key = 'index') {
  const value = field(input, key);
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value < 65536
    ? value
    : undefined;
}
export function count(input: unknown, key: string) {
  const value = field(input, key);
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
}
export function kind(item: unknown) {
  return string(item, 'type');
}
export function fragmentLength(raw: unknown) {
  if (typeof raw !== 'string') return 0;
  return raw.length > 16 * 1024 * 1024 ? 16 * 1024 * 1024 : Buffer.byteLength(raw);
}
export function* entries(items: unknown[] | undefined, limit = 4096): Generator<[number, unknown]> {
  if (!items) return;
  const length = Math.min(limit, items.length);
  for (let i = 0; i < length; i++) {
    const own = Object.getOwnPropertyDescriptor(items, i);
    if (own && 'value' in own) yield [i, own.value];
  }
}
