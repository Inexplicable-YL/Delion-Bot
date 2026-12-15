import { expect, it } from 'vitest';
import { serverRetryDelayMs } from '../../../src/core/agent/retry-hint';

const now = Date.parse('2026-12-15T00:00:00Z');

it('按服务端提示算出重试等待时间，限流重置时间只在 429 时采用，最长 120 秒', () => {
  expect(serverRetryDelayMs(503, { 'Retry-After-Ms': '250' }, now)).toBe(250);
  expect(serverRetryDelayMs(429, { 'retry-after': '3' }, now)).toBe(3_000);
  expect(serverRetryDelayMs(503, { 'retry-after': 'Tue, 15 Dec 2026 00:00:05 GMT' }, now)).toBe(
    5_000,
  );
  expect(serverRetryDelayMs(429, { 'x-ratelimit-reset-requests': '1m30s' }, now)).toBe(90_000);
  expect(serverRetryDelayMs(429, { 'x-ratelimit-reset': String(now / 1000 + 7) }, now)).toBe(7_000);
  expect(serverRetryDelayMs(503, { 'x-ratelimit-reset-requests': '1s' }, now)).toBeUndefined();
  expect(serverRetryDelayMs(429, { 'retry-after': '3600' }, now)).toBe(120_000);
  expect(serverRetryDelayMs(429, {}, now)).toBeUndefined();
  expect(serverRetryDelayMs(200, { 'retry-after': '3' }, now)).toBeUndefined();
});
