import { expect, it } from 'vitest';
import {
  followServerRetryDelay,
  messageRetryDelayMs,
  serverRetryDelayMs,
} from '../../../../src/core/agent/stream/retry-hint';

const now = Date.parse('2026-12-15T00:00:00Z');
const delay = (status: number, headers: Record<string, string>) =>
  serverRetryDelayMs(status, headers, 120_000, now);

it('按服务端提示算出重试等待时间，限流重置时间只在 429 时采用，不超过上限', () => {
  expect(delay(503, { 'Retry-After-Ms': '250' })).toBe(250);
  expect(delay(429, { 'retry-after': '3' })).toBe(3_000);
  expect(delay(503, { 'retry-after': 'Tue, 15 Dec 2026 00:00:05 GMT' })).toBe(5_000);
  expect(delay(429, { 'x-ratelimit-reset-requests': '1m30s' })).toBe(90_000);
  expect(delay(429, { 'x-ratelimit-reset': String(now / 1000 + 7) })).toBe(7_000);
  expect(delay(503, { 'x-ratelimit-reset-requests': '1s' })).toBeUndefined();
  expect(delay(429, { 'retry-after': '3600' })).toBe(120_000);
  expect(delay(429, {})).toBeUndefined();
  expect(delay(200, { 'retry-after': '3' })).toBeUndefined();
});

it('从错误正文读出服务端要求的重试等待，不超过上限', () => {
  const hint = (text: string) => messageRetryDelayMs(text, 600_000);
  expect(hint('Rate limit reached. Please try again in 3s.')).toBe(3_000);
  expect(hint('Retry after 2 minutes 30 seconds.')).toBe(150_000);
  expect(hint('try again in 500ms')).toBe(500);
  expect(hint('{"error":{"details":[{"retryDelay":"47.5s"}]}}')).toBe(47_500);
  expect(hint('please retry in 2 minutes')).toBe(120_000);
  expect(hint('invalid api key')).toBeUndefined();
  expect(messageRetryDelayMs('try again in 30s', 5_000)).toBe(5_000);
});

it('restores retry policy overrides when the agent settles without another response', () => {
  const handlers = new Map<string, (event: unknown) => void>();
  const state = { enabled: true, maxRetries: 3, baseDelayMs: 111, maxAgentDelayMs: 222 };
  const settings = {
    getRetrySettings: () => ({ ...state }),
    applyOverrides: ({ retry }: { retry: Partial<typeof state> }) => {
      Object.assign(state, retry);
    },
  };
  followServerRetryDelay(
    {
      on: (event: string, handler: (value: unknown) => void) => {
        handlers.set(event, handler);
        return () => {};
      },
    } as never,
    settings as never,
    () => 120_000,
  );
  handlers.get('after_provider_response')?.({ status: 429, headers: { 'retry-after': '60' } });
  expect(state).toMatchObject({ baseDelayMs: 60_000, maxAgentDelayMs: 60_000 });

  handlers.get('agent_settled')?.({ aborted: true });
  expect(state).toMatchObject({ baseDelayMs: 111, maxAgentDelayMs: 222 });
});

it('waits only for exhausted limits and combines simultaneous resets independently of header order', () => {
  const fields = {
    'X-RateLimit-Remaining-Requests': '20',
    'X-RateLimit-Reset-Requests': '110s',
    'x-ratelimit-remaining-tokens': '0',
    'x-ratelimit-reset-tokens': '3.5s',
    'anthropic-ratelimit-input-tokens-remaining': '0',
    'anthropic-ratelimit-input-tokens-reset': '2026-12-15T00:00:08Z',
  };
  expect(delay(429, fields)).toBe(8000);
  expect(delay(429, Object.fromEntries(Object.entries(fields).reverse()))).toBe(8000);
  expect(delay(429, { ...fields, 'Retry-After': '1.25' })).toBe(1250);
  expect(
    delay(429, { 'x-ratelimit-remaining-requests': '2', 'x-ratelimit-reset-requests': '10s' }),
  ).toBeUndefined();
});

it('falls through invalid hints, recognizes absolute millisecond timestamps and respects an explicit zero', () => {
  expect(delay(429, { 'retry-after-ms': '  ', 'retry-after': '2' })).toBe(2000);
  expect(delay(429, { 'retry-after': '-1', 'x-ratelimit-reset-ms': String(now + 2000) })).toBe(
    2000,
  );
  expect(delay(429, { 'retry-after': 'invalid', 'ratelimit-reset': '5' })).toBe(5000);
  expect(delay(429, { 'retry-after-ms': '0', 'retry-after': '10' })).toBe(0);
  expect(messageRetryDelayMs('Retry in 1 hour', 30000)).toBe(30000);
  expect(messageRetryDelayMs('Retry after 3 model requests', 30000)).toBeUndefined();
});
