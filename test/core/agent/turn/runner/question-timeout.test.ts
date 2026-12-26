import { it, expect, vi, afterEach } from 'vitest';
import {
  cancelQuestion,
  scheduleQuestion,
} from '../../../../../src/core/agent/turn/runner/question-timeout';
function fixture() {
  vi.useFakeTimers();
  const host = {
    eligible: vi.fn(() => true),
    busy: vi.fn(() => false),
    deliver: vi.fn(async () => undefined),
    failed: vi.fn(),
  };
  const owner = {};
  const question = { turnId: 'old', content: 'default' };
  scheduleQuestion(owner, question, host);
  return { host, owner, question };
}
afterEach(() => vi.useRealTimers());
it('makes a user answer during compaction take precedence over a scheduled default', async () => {
  const { owner, host } = fixture();
  host.busy.mockReturnValue(true);
  await vi.advanceTimersByTimeAsync(60000);
  cancelQuestion(owner);
  host.busy.mockReturnValue(false);
  await vi.advanceTimersByTimeAsync(2000);
  expect(host.deliver).not.toHaveBeenCalled();
});
it('rechecks the active goal and delivers once after compaction finishes', async () => {
  const { host, question } = fixture();
  host.busy.mockReturnValueOnce(true);
  await vi.advanceTimersByTimeAsync(60000);
  expect(host.deliver).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(65000);
  expect(host.eligible).toHaveBeenCalledTimes(2);
  expect(host.deliver).toHaveBeenCalledExactlyOnceWith(question);
});
it('does not resurrect an obsolete timed question after replacing it', async () => {
  const { owner, host } = fixture();
  await vi.advanceTimersByTimeAsync(59990);
  scheduleQuestion(owner, { turnId: 'new', content: 'updated' }, host);
  await vi.advanceTimersByTimeAsync(20);
  expect(host.deliver).not.toHaveBeenCalled();
  host.eligible.mockReturnValue(false);
  await vi.advanceTimersByTimeAsync(65000);
  expect(host.deliver).not.toHaveBeenCalled();
});
it('abandons a stale answer after prolonged compaction', async () => {
  const { host } = fixture();
  host.busy.mockReturnValue(true);
  await vi.advanceTimersByTimeAsync(120000);
  host.busy.mockReturnValue(false);
  await vi.advanceTimersByTimeAsync(60000);
  expect(host.deliver).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
