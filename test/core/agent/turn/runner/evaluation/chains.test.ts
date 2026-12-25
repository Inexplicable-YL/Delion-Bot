import { expect, it } from 'vitest';
import {
  AttemptLedger,
  type AttemptOutcome,
} from '../../../../../../src/core/agent/turn/runner/attempts';
const outcome: AttemptOutcome = {
  reason: 'stop',
  usage: { input: 10, output: 4, cacheRead: 0, cacheWrite: 0 },
  images: 1,
  omitted: 0,
  remembered: 0,
  gapMs: 0,
  requestBytes: 77,
};
it('associates overlapping fallback attempts with the stream that requested them', () => {
  let now = 0;
  const ledger = new AttemptLedger(() => now);
  const a = {},
    b = {};
  const first = ledger.begin(false, a)!;
  first.dispatch();
  const second = ledger.begin(false, b)!;
  second.dispatch();
  now = 30;
  first.finish({ ...outcome, reason: 'error', retry: 'omit' });
  now = 50;
  second.finish({ ...outcome, reason: 'error', retry: 'reduce' });
  const retry = ledger.begin(false, b)!;
  retry.dispatch();
  now = 80;
  retry.finish({ ...outcome, mediaFallback: 'reduce' });
  const interrupted = ledger.begin(false, a)!;
  interrupted.metering();
  interrupted.finish({ ...outcome, mediaFallback: 'omit', reason: 'error' });
  expect(ledger.close()?.main).toMatchObject({
    sent: 3,
    notSent: 1,
    chains: {
      requests: 2,
      settled: 2,
      irregular: 0,
      payloadBytes: 231,
      retries: { recovered: 1, interrupted: 1, discardedMs: 80 },
    },
  });
});
