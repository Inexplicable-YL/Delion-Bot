import { expect, it } from 'vitest';
import type { AgentToolResult } from '../../../../src/core/protocol/agent';
import { recordToolProgress } from '../../../../src/core/agent/session/tool-progress';

it('keeps the most recent unfinished tool active when parallel calls settle out of order', () => {
  const steps = new Map<string, AgentToolResult>();
  const run: { tool?: string } = {};
  const start = (toolCallId: string, toolName: string) =>
    recordToolProgress(steps, run, {
      type: 'tool_execution_start',
      toolCallId,
      toolName,
      args: {},
    });
  const finish = (toolCallId: string, toolName: string, isError = false) =>
    recordToolProgress(steps, run, {
      type: 'tool_execution_end',
      toolCallId,
      toolName,
      result: { content: [] },
      isError,
    });
  start('a', 'read');
  start('b', 'list');
  start('c', 'search');
  finish('b', 'list');
  expect(run.tool).toBe('search');
  finish('c', 'search', true);
  expect(steps.get('c')?.output?.isError).toBe(true);
  expect(run.tool).toBe('read');
  start('d', 'read');
  finish('a', 'read');
  expect(run.tool).toBe('read');
  finish('d', 'read');
  expect(run.tool).toBeUndefined();
});
