import type { ProviderResponse } from '@earendil-works/pi-ai';
import { types } from 'node:util';

const knownHeaders = new Set([
  'retry-after',
  'retry-after-ms',
  'x-should-retry',
  'x-ratelimit-reset-requests',
  'x-ratelimit-reset-tokens',
  'x-ms-retry-after-ms',
]);
const transientCodes = new Set([
  'ECONNRESET',
  'ENETUNREACH',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ECONNABORTED',
  'EPIPE',
  'EHOSTUNREACH',
  'UND_ERR_SOCKET',
  'ERR_STREAM_PREMATURE_CLOSE',
]);
const timeoutCodes = new Set([
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'ESOCKETTIMEDOUT',
]);
function field(value: unknown, name: string): unknown {
  if (!value || typeof value !== 'object' || types.isProxy(value)) return;
  const descriptor = Object.getOwnPropertyDescriptor(value, name);
  return descriptor && 'value' in descriptor ? descriptor.value : undefined;
}
function statusCode(input: unknown) {
  const status = typeof input === 'string' && /^[45]\d\d$/.test(input) ? Number(input) : input;
  return typeof status === 'number' && Number.isInteger(status) && status >= 400 && status < 600
    ? status
    : undefined;
}
function mergeHeaders(target: Record<string, string>, source: unknown) {
  if (!source || typeof source !== 'object' || types.isProxy(source)) return;
  function accept(name: string, value: unknown) {
    const key = name.toLowerCase();
    if (!knownHeaders.has(key)) return;
    if (typeof value === 'number' && Number.isFinite(value)) value = String(value);
    if (typeof value !== 'string' || value.length > 256 || /[\r\n]/.test(value)) return;
    const normalized = value.trim();
    if (!normalized) return;
    if (
      !Object.hasOwn(target, key) ||
      (key === 'x-should-retry' && normalized.toLowerCase() === 'false')
    )
      target[key] = normalized;
  }
  if (source instanceof Headers) {
    for (const name of knownHeaders) accept(name, source.get(name));
    return;
  }
  for (const name of Object.keys(source).slice(0, 128)) accept(name, field(source, name));
}
function errorLabel(code: unknown) {
  if (typeof code !== 'string' || code.length > 80) return;
  if (timeoutCodes.has(code) || code === 'TimeoutError') return 'Provider timed out';
  if (transientCodes.has(code)) return 'Network error';
  switch (code) {
    case 'insufficient_quota':
    case 'billing_hard_limit_reached':
      return 'Quota exceeded';
    case 'invalid_api_key':
    case 'authentication_error':
      return 'Authentication error';
    case 'context_length_exceeded':
      return 'Context length exceeded';
    case 'content_filter':
    case 'content_policy_violation':
      return 'Content policy';
    case 'rate_limit_exceeded':
    case 'rate_limit_error':
      return 'Rate limit';
    case 'overloaded_error':
      return 'Overloaded';
  }
}
export function transportFailure(cause: unknown, received?: ProviderResponse) {
  const headers: Record<string, string> = {};
  mergeHeaders(headers, received?.headers);
  let status = statusCode(received?.status);
  const visited = new Set<unknown>();
  const pending = [cause];
  const descriptions = new Set<string>();
  const labels = new Set<string>();
  for (let cursor = 0; cursor < pending.length && cursor < 16; cursor++) {
    const value = pending[cursor];
    if (!value || visited.has(value)) continue;
    visited.add(value);
    if (typeof value === 'string') {
      descriptions.add(value.slice(0, 2048));
      continue;
    }
    if (typeof value !== 'object' || types.isProxy(value)) continue;
    status ??= statusCode(field(value, 'status')) ?? statusCode(field(value, 'statusCode'));
    mergeHeaders(headers, field(value, 'headers'));
    const message = field(value, 'message');
    if (typeof message === 'string' && message.trim()) descriptions.add(message.slice(0, 2048));
    for (const key of ['code', 'type', 'name']) {
      const label = errorLabel(field(value, key));
      if (label) labels.add(label);
    }
    if (value instanceof DOMException && value.name === 'TimeoutError')
      labels.add('Provider timed out');
    for (const name of ['response', 'error', 'cause', 'body']) {
      const inner = field(value, name);
      if (inner && typeof inner === 'object') pending.push(inner);
    }
    const children = field(value, 'errors');
    if (Array.isArray(children) && !types.isProxy(children))
      for (let i = 0; i < 4; i++) {
        const next = field(children, String(i));
        if (next) pending.push(next);
      }
  }
  const message =
    [...labels, ...(status ? ['HTTP ' + status] : []), ...descriptions].join(': ').slice(0, 8192) ||
    'Provider failed';
  const response: ProviderResponse | undefined =
    status !== undefined || received || Object.keys(headers).length
      ? { status: status ?? received?.status ?? 0, headers }
      : undefined;
  return { message, response };
}
