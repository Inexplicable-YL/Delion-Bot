import { expect, it } from 'vitest';
import { SubagentProgress } from '../../../../src/core/agent/tasks/subagent-progress';
import { taskOutputResult } from '../../../../src/core/agent/tasks/task-output';

it('keeps the remaining parallel call visible and exposes only tool names in background progress', () => {
  const progress = new SubagentProgress();
  const first = {
    type: 'tool_execution_start' as const,
    toolCallId: 'a',
    toolName: 'read',
    args: { path: 'private.txt' },
  };
  const second = { ...first, toolCallId: 'b', toolName: 'run_code' };
  progress.observe(first);
  progress.observe(second);
  progress.observe({ ...first, toolCallId: 'nested', parentToolCallId: 'b' });
  progress.observe({ ...second, type: 'tool_execution_end', isError: true, result: {} });
  expect(progress.current).toEqual({ name: 'read', target: 'private.txt' });
  const response = taskOutputResult(
    {
      taskId: 'child',
      kind: 'subagent',
      status: 'running',
      statusText: 'running',
      startedAt: 1,
      notified: false,
      collected: false,
      progress: progress.snapshot(),
    },
    'json',
  );
  expect(JSON.parse(response.content[0]!.text).progress).toEqual({
    started: 2,
    interrupted: 0,
    active: ['read'],
    completed: 0,
    failed: 1,
  });
  expect(response.content[0]!.text).not.toContain('private.txt');
  progress.observe({ ...first, type: 'tool_execution_end', isError: false, result: {} });
  expect(progress.snapshot()).toEqual({
    started: 2,
    interrupted: 0,
    active: [],
    completed: 1,
    failed: 1,
  });
  progress.observe({ ...first, toolCallId: 'unfinished' });
  progress.finish();
  expect(progress.snapshot()).toEqual({
    started: 3,
    active: [],
    completed: 1,
    failed: 1,
    interrupted: 1,
  });
});
