// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  localStorage.clear();
  vi.useRealTimers();
  vi.resetModules();
});

it('persists the cleared history boundary for the selected session across reloads', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(6000);
  const { useTaskHistory } = await import('../../../../../src/modules/chat/view/tab/task-history');
  useTaskHistory.getState().clearFinished('first', 'bash');
  expect(useTaskHistory.getState().clearedBefore).toEqual({ first: { bash: 6000 } });
  vi.resetModules();
  const reloaded = await import('../../../../../src/modules/chat/view/tab/task-history');
  expect(reloaded.useTaskHistory.getState().clearedBefore).toEqual({ first: { bash: 6000 } });
  vi.setSystemTime(7000);
  reloaded.useTaskHistory.getState().clearFinished('first', 'subagent');
  expect(reloaded.useTaskHistory.getState().clearedBefore).toEqual({
    first: { bash: 6000, subagent: 7000 },
  });
});
