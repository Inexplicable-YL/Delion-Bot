import { describe, it, expect } from 'vitest';
import {
  AttemptLedger,
  registerAttempts,
  routeAttempt,
  type AttemptOutcome,
} from '../../../../../src/core/agent/turn/runner/attempts';
const success: AttemptOutcome = {
  reason: 'stop',
  usage: { input: 10, output: 4, cacheRead: 9, cacheWrite: 0 },
  images: 2,
  remembered: 0,
  omitted: 0,
  requestBytes: 256,
  gapMs: 24,
  status: 200,
  headerWaitMs: 9,
  firstOutputMs: 20,
};
const failure: AttemptOutcome = {
  ...success,
  reason: 'error',
  failure: 'media',
  status: 400,
  retry: 'content',
  firstOutputMs: undefined,
};
describe('physical request accounting', () => {
  it('keeps overlapping summary calls separate and counts their wall time once', () => {
    let now = 0;
    const ledger = new AttemptLedger(() => now);
    const response = ledger.begin(false)!;
    const summary = ledger.begin(true)!;
    response.dispatch();
    now = 10;
    summary.dispatch();
    now = 40;
    response.finish(success);
    now = 50;
    summary.finish(success);
    expect(ledger.close()).toMatchObject({
      main: { sent: 1, settled: 1, usage: { total: 23 } },
      compaction: { sent: 1, settled: 1 },
      busyMs: 50,
      settledWorkMs: 80,
      peakConcurrent: 2,
    });
    expect(ledger.close()).toBeUndefined();
  });
  it('does not claim a send for a declined meter, and ignores duplicate callbacks', () => {
    const ledger = new AttemptLedger();
    const first = ledger.begin(false)!;
    first.dispatch();
    first.dispatch();
    first.finish(failure);
    first.finish(success);
    const next = ledger.begin(false)!;
    next.metering();
    next.finish({ ...failure, retry: undefined });
    next.dispatch();
    expect(ledger.close()?.main).toMatchObject({
      sent: 1,
      settled: 1,
      open: 0,
      deniedByMeter: 1,
      notSent: 1,
      failed: 1,
      usage: { total: 23 },
      media: { scheduled: 1, resent: 0 },
    });
  });
  it('separates rejected usage from the cost of the recovered request', () => {
    const ledger = new AttemptLedger();
    const first = ledger.begin(false)!;
    first.dispatch();
    first.finish(failure);
    const second = ledger.begin(false)!;
    second.dispatch();
    second.finish({ ...success, mediaFallback: 'content', omitted: 1, images: 1 });
    expect(ledger.close()?.main).toMatchObject({
      sent: 2,
      completed: 1,
      failed: 1,
      usage: { total: 46 },
      discardedUsage: { total: 23 },
      payload: { bytes: 512, count: 2 },
      statuses: { 400: 1, 200: 1 },
      media: {
        images: 3,
        omitted: 1,
        scheduled: 1,
        resent: 1,
        recovered: 1,
        resendUsage: { total: 23 },
      },
    });
  });
  it('isolates identical turn IDs in parallel sessions and rejects late events after teardown', () => {
    const a = { sessionId: 'a', turnId: 't' },
      b = { sessionId: 'b', turnId: 't' };
    const first = new AttemptLedger();
    const second = new AttemptLedger();
    const offA = registerAttempts(a, first);
    const offB = registerAttempts(b, second);
    try {
      const open = routeAttempt(a, false)!;
      open.dispatch();
      offA();
      expect(routeAttempt(a, false)).toBeUndefined();
      expect(first.close()?.main.open).toBe(1);
      open.finish(failure);
      const done = routeAttempt(b, true)!;
      done.dispatch();
      done.finish(success);
      expect(second.close()).toMatchObject({
        main: { sent: 0 },
        compaction: { sent: 1, completed: 1 },
      });
    } finally {
      offA();
      offB();
    }
  });
  it('does not drop a replacement subscription when a previous owner closes late', () => {
    const key = { sessionId: 'one', turnId: 'same' };
    const removeFirst = registerAttempts(key, new AttemptLedger());
    const current = new AttemptLedger();
    const removeSecond = registerAttempts(key, current);
    try {
      removeFirst();
      const request = routeAttempt(key, false)!;
      request.dispatch();
      request.finish(success);
      expect(current.close()?.main.sent).toBe(1);
    } finally {
      removeSecond();
    }
  });
});
