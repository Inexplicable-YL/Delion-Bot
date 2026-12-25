import { it, expect, vi } from 'vitest';
import { attemptsPage } from '../../../../../../src/core/agent/turn/runner/diagnostics/page';
const item = (value: object) => ({
  metrics: JSON.stringify({
    startedAt: 1000,
    requestId: 'secret-request',
    outcome: 'stop',
    httpStatus: 200,
    firstOutputMs: 20,
    durationMs: 60,
    inputTokens: 100,
    outputTokens: 4,
    dispatch: { payload: { published: 1, private: 'secret-payload' }, responses: { received: 1 } },
    ...value,
  }),
});
it('links retained attempts without projecting raw identifiers, provider payloads or malformed rows', () => {
  const corrupt = vi.fn();
  const records = [
    item({ mediaFallback: 'omit' }),
    item({ outcome: 'error', failure: 'media', mediaRetry: 'omit', httpStatus: 400 }),
    { metrics: 'null' },
    { metrics: 'bad' },
    item({ requestId: 'other', outcome: 'aborted' }),
  ];
  const report = attemptsPage({ context: 'attempts' }, 65536, records, corrupt);
  const text = report.content[0]!.text;
  expect(text).not.toContain('secret');
  expect(corrupt).toHaveBeenCalledTimes(2);
  expect(JSON.parse(text)).toMatchObject({
    total: 3,
    errors: 1,
    failureRate: 0.5,
    chains: { requests: 2, resent: 1, recovered: 1 },
    costs: { observed: { total: 312 }, discarded: { total: 208 } },
  });
});
it('fits a complete row and advances pagination even in a narrow context', () => {
  const rows = Array.from({ length: 8 }, (_, i) =>
    item({
      requestId: String(i),
      model: 'x'.repeat(120),
      api: 'x'.repeat(120),
      provider: 'x'.repeat(120),
      delivery: { terminal: true, visibleBytes: 100, frames: 50 },
      timing: { headerWaitMs: 21 },
      wire: { events: 50, usage: { samples: 20 } },
    }),
  );
  const report = attemptsPage({ context: 'attempts' }, 2048, rows, vi.fn());
  const text = report.content[0]!.text;
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(2048);
  expect(JSON.parse(text).nextOffset).toBeGreaterThan(0);
});
