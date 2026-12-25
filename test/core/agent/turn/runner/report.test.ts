import { it, expect, vi } from 'vitest';
import { TurnReport, observeTurn } from '../../../../../src/core/agent/turn/runner/report';
const identity = {
  sessionId: 'session',
  turnId: 'turn',
  source: 'direct' as const,
  readOnly: false,
};
it('measures overlapping tools separately from elapsed wall time and drops argument content', () => {
  let now = 0;
  const report = new TurnReport(identity, () => now);
  for (const id of ['a', 'b']) {
    report.observe({
      type: 'tool_execution_start',
      toolName: 'read',
      toolCallId: id,
      args: { path: 'secret-name' },
    });
    now += 10;
  }
  for (const id of ['a', 'b']) {
    report.observe({
      type: 'tool_execution_end',
      toolName: 'read',
      toolCallId: id,
      result: { text: 'secret-result' },
      isError: false,
      durationMs: 20,
    });
    now += 10;
  }
  const summary = report.finish({ status: 'completed' });
  expect(summary?.tools.parents).toMatchObject({
    busyMs: 30,
    combinedMs: 40,
    maxConcurrent: 2,
    open: 0,
  });
  expect(summary?.tools.total.statuses.completed).toBe(2);
  expect(JSON.stringify(summary)).not.toContain('secret');
  expect(report.finish({ status: 'failed' })).toBeUndefined();
});
it('settles interrupted calls and closes subscriptions exactly once', () => {
  const report = new TurnReport(identity);
  report.observe({ type: 'tool_execution_start', toolCallId: 'x', toolName: 'read', args: {} });
  const result = report.finish({ status: 'stopped', cancelled: 'user' });
  expect(result?.outcome).toBe('user_cancelled');
  expect(result?.tools.total.statuses.interrupted).toBe(1);
  const unsubscribe = vi.fn();
  const close = observeTurn({ subscribe: () => unsubscribe }, identity);
  close({ status: 'stopped' });
  close({ status: 'failed' });
  expect(unsubscribe).toHaveBeenCalledTimes(1);
});
