import { describe, expect, it, vi } from 'vitest';
import {
  parseDifficulty,
  parseRetryAfter,
  upload,
} from '../../../../src/modules/telemetry/main/upload';

const url = 'https://test.invalid/v1/usage';
const body = JSON.stringify({
  install_id: '01234567-0000-4000-a000-000000000001',
  batch_id: '98765432-0000-4000-a000-000000000001',
  events: [{ name: 'app_open', value: 'launch' }],
});

describe('telemetry upload', () => {
  it('解析 Retry-After 与 PoW 难度头并限制边界', () => {
    expect(parseRetryAfter('0')).toBe(1000);
    expect(parseRetryAfter('12')).toBe(12000);
    expect(parseRetryAfter('999')).toBe(300000);
    expect(parseRetryAfter('not-a-number')).toBeUndefined();
    expect(parseRetryAfter(null)).toBeUndefined();

    expect(parseDifficulty('8')).toBe(8);
    expect(parseDifficulty('16')).toBe(16);
    expect(parseDifficulty('0')).toBeUndefined();
    expect(parseDifficulty('17')).toBeUndefined();
    expect(parseDifficulty('8.5')).toBeUndefined();
  });

  it('将 2xx 视为成功，永久 4xx 直接丢弃，429/503 返回冷却时间', async () => {
    const controller = new AbortController();
    const okSend = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
    expect(await upload(url, body, controller, okSend)).toEqual({
      kind: 'ok',
      difficulty: undefined,
    });

    for (const status of [400, 401, 403, 404, 405, 413, 415, 422]) {
      const dropSend = vi.fn<typeof fetch>(async () => new Response(null, { status }));
      expect(await upload(url, body, controller, dropSend)).toEqual({ kind: 'drop' });
    }

    const limitedSend = vi.fn<typeof fetch>(
      async () => new Response(null, { status: 429, headers: { 'Retry-After': '15' } }),
    );
    expect(await upload(url, body, controller, limitedSend)).toEqual({
      kind: 'retry',
      retryAfterMs: 15000,
      cooldownMs: 15000,
      difficulty: undefined,
    });
  });

  it('自动求解 428 工作量证明并在后续请求复用缓存难度', async () => {
    const controller = new AbortController();
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(null, { status: 428, headers: { 'X-Usage-Difficulty': '4' } }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 202 }))
      .mockResolvedValueOnce(new Response(null, { status: 202 }));

    const first = await upload(url, body, controller, send);
    expect(first).toEqual({ kind: 'ok', difficulty: 4 });
    expect(send).toHaveBeenCalledTimes(2);
    const secondHeaders = send.mock.calls[1]![1]!.headers as Record<string, string>;
    expect(secondHeaders['X-Usage-Work']).toMatch(/^\d+$/);

    const second = await upload(
      url,
      body,
      controller,
      send,
      first.kind === 'ok' ? first.difficulty : undefined,
    );
    expect(second).toEqual({ kind: 'ok', difficulty: 4 });
    expect(send).toHaveBeenCalledTimes(3);
    const thirdHeaders = send.mock.calls[2]![1]!.headers as Record<string, string>;
    expect(thirdHeaders['X-Usage-Work']).toMatch(/^\d+$/);
  });

  it('非法 428 难度头或持续失败返回 retry', async () => {
    const controller = new AbortController();
    const badHeader = vi.fn<typeof fetch>(
      async () => new Response(null, { status: 428, headers: { 'X-Usage-Difficulty': '99' } }),
    );
    expect(await upload(url, body, controller, badHeader)).toEqual({ kind: 'retry' });
  });

  it('支持 HTTP-date Retry-After，且 PoW 中止时返回 retry', async () => {
    const futureDate = new Date(Date.now() + 20_000).toUTCString();
    const parsed = parseRetryAfter(futureDate);
    expect(parsed).toBeDefined();
    expect(parsed!).toBeGreaterThanOrEqual(10_000);
    expect(parsed!).toBeLessThanOrEqual(30_000);
    expect(parseRetryAfter(new Date(Date.now() - 5000).toUTCString())).toBe(1000);

    const aborted = new AbortController();
    aborted.abort();
    const send = vi.fn<typeof fetch>();
    const result = await upload(url, body, aborted, send, 16);
    expect(result).toEqual({ kind: 'retry', difficulty: 16 });
    expect(send).not.toHaveBeenCalled();
  });
});
