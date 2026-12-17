import { afterEach, expect, it, vi } from 'vitest';
import { saveGoal } from '../../../../src/core/agent/session/goal';
import type { Live } from '../../../../src/core/agent/session/live';

afterEach(() => vi.useRealTimers());

it('clears a pending goal auto-answer timer when the objective is edited', () => {
  vi.useFakeTimers();
  const fired = vi.fn();
  const entry: Live = {
    goal: { objective: '检查 A', status: 'active', rounds: 1, maxRounds: 5 },
    session: { sessionManager: { appendCustomEntry: vi.fn() } },
  } as never;
  entry.questionTimer = setTimeout(fired, 60_000) as never;

  saveGoal(entry, { objective: '检查 B', status: 'active', rounds: 1, maxRounds: 5 });
  vi.advanceTimersByTime(60_000);

  expect(fired).not.toHaveBeenCalled();
});
