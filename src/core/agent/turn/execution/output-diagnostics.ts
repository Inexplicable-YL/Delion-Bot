import { types } from 'node:util';
import type { AssistantMessage } from '@earendil-works/pi-ai';
import { OutputError } from './output';
import { validateToolArguments } from './value';
type Diagnostics = NonNullable<AssistantMessage['diagnostics']>;
type Diagnostic = Diagnostics[number];
type ErrorInfo = NonNullable<Diagnostic['error']>;
function invalid(): never {
  throw new OutputError('invalid_metadata');
}
function record(input: unknown): asserts input is object {
  if (!input || typeof input !== 'object' || types.isProxy(input) || Array.isArray(input))
    invalid();
  const proto = Object.getPrototypeOf(input);
  if (proto !== Object.prototype && proto !== null) invalid();
}
function field(input: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(input, key);
  if (!descriptor) return;
  if (!('value' in descriptor)) invalid();
  return descriptor.value;
}
function required(input: unknown, limit: number) {
  if (typeof input !== 'string' || input.length > limit) invalid();
  return input;
}
function info(input: unknown): ErrorInfo {
  record(input);
  const result: ErrorInfo = { message: required(field(input, 'message'), 524288) };
  for (const key of ['stack', 'name'] as const) {
    const value = field(input, key);
    if (value !== undefined) result[key] = required(value, key === 'stack' ? 524288 : 2048);
  }
  const code = field(input, 'code');
  if (code !== undefined) {
    if (typeof code === 'number' && Number.isFinite(code)) result.code = code;
    else result.code = required(code, 8192);
  }
  return result;
}
function diagnostic(value: unknown, remaining: number): Diagnostic {
  record(value);
  const type = required(field(value, 'type'), 2048);
  const timestamp = field(value, 'timestamp');
  if (!type || typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp < 0)
    invalid();
  const item: Diagnostic = { type, timestamp };
  const error = field(value, 'error');
  if (error !== undefined) item.error = info(error);
  const details = field(value, 'details');
  if (details !== undefined) {
    const verdict = validateToolArguments(details, {
      bytes: remaining,
      depth: 30,
      nodes: 16384,
      maxKeys: 4096,
    });
    if (!verdict.valid) invalid();
    item.details = structuredClone(details) as Diagnostic['details'];
  }
  return item;
}
export function snapshotDiagnostics(value: unknown): Diagnostics {
  if (
    types.isProxy(value) ||
    !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype ||
    value.length > 128
  )
    invalid();
  const result: Diagnostics = [];
  let remaining = 1024 * 1024;
  for (let index = 0; index < value.length; index++) {
    const item = diagnostic(field(value, String(index)), remaining);
    remaining -= Buffer.byteLength(JSON.stringify(item));
    if (remaining < 0) invalid();
    result.push(item);
  }
  return result;
}
