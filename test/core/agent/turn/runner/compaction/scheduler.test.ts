import { expect, it, vi } from 'vitest';
import { CompactionScheduler } from '../../../../../../src/core/agent/turn/runner/compaction/scheduler';
function fixture() {
  const life = {
    enabled: true,
    active: true,
    busy: false,
    threshold: 10000,
    customTrigger: true,
    pendingInput: false,
    summaryFailed: false,
    cancelled: false,
  };
  const pressure = { contextWindow: 12000, tokens: 10500 };
  const revision = { value: 'a' };
  const release = vi.fn();
  const run = vi.fn(async (_trim: boolean) => {
    revision.value += '1';
    pressure.tokens = 3100;
  });
  const error = vi.fn();
  const warm = vi.fn(() => true);
  const progress = vi.fn(() => true);
  const scheduler = new CompactionScheduler({
    lifecycle: () => life,
    revision: () => revision.value,
    usage: () => pressure,
    progress,
    warm,
    enter: () => release,
    run,
    error,
  });
  return { life, pressure, revision, release, run, error, warm, progress, scheduler };
}
it('falls back to local trim once and reports released tokens on the same branch', async () => {
  const f = fixture();
  f.run.mockRejectedValueOnce(new Error('Summarization failed: offline'));
  await f.scheduler.evaluate('admission');
  expect(f.run.mock.calls).toEqual([[false], [true]]);
  expect(f.release).toHaveBeenCalledOnce();
  expect(f.error).not.toHaveBeenCalled();
  expect(f.scheduler.snapshot().attempts).toMatchObject([
    { outcome: 'recovered', fallback: true, releasedTokens: 7400, changed: true },
  ]);
});
it.each(['cancel', 'fork', 'supersede'] as const)(
  'never trims a branch that changed during summarization: %s',
  async (mode) => {
    const f = fixture();
    const blocked = Promise.withResolvers<void>();
    f.run.mockImplementationOnce(() => blocked.promise);
    const first = f.scheduler.evaluate('admission');
    await f.scheduler.evaluate('settlement');
    if (mode === 'fork') f.revision.value = 'other';
    else if (mode === 'cancel') f.life.cancelled = true;
    else f.life.active = false;
    blocked.reject(new Error('Summarization failed: stopped'));
    await first;
    expect(f.run).toHaveBeenCalledOnce();
    expect(f.release).toHaveBeenCalledOnce();
    expect(f.error).not.toHaveBeenCalled();
    expect(f.scheduler.snapshot().attempts).toMatchObject([
      { reason: 'in_progress' },
      { outcome: 'cancelled' },
    ]);
  },
);
it('does not precompute an unchanged branch or pending user question', async () => {
  const f = fixture();
  f.pressure.tokens = 8200;
  f.life.pendingInput = true;
  await f.scheduler.evaluate('settlement');
  expect(f.warm).not.toHaveBeenCalled();
  f.life.pendingInput = false;
  await f.scheduler.evaluate('settlement');
  await f.scheduler.evaluate('settlement');
  expect(f.warm).toHaveBeenCalledOnce();
  f.pressure.tokens = 11000;
  await f.scheduler.evaluate('admission');
  expect(f.run).toHaveBeenCalledOnce();
});
it('avoids retrying failed local trim and suppresses precomputation after a failed summary', async () => {
  const f = fixture();
  f.life.summaryFailed = true;
  f.run.mockRejectedValue(new Error('Summarization failed: bad input'));
  await f.scheduler.evaluate('admission');
  expect(f.run.mock.calls).toEqual([[true]]);
  expect(f.error).toHaveBeenCalledOnce();
  expect(f.release).toHaveBeenCalledOnce();
  f.pressure.tokens = 9000;
  await f.scheduler.evaluate('settlement');
  expect(f.warm).not.toHaveBeenCalled();
});
it('requires actual progress and ignores invalid measurements', async () => {
  const f = fixture();
  f.progress.mockReturnValue(false);
  await f.scheduler.evaluate('admission');
  f.pressure.tokens = NaN;
  await f.scheduler.evaluate('admission');
  expect(f.run).not.toHaveBeenCalled();
  expect(f.progress).toHaveBeenCalledOnce();
});
