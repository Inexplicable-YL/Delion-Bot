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

it('accounts for stalled tool work and incomplete delivery without logging call identities', () => {
  let now = 0;
  const report = new TurnReport(identity, () => now);
  report.observe({
    type: 'tool_execution_start',
    toolName: 'read',
    toolCallId: 'private-identifier',
    args: {},
  });
  now = 14;
  report.finalizing();
  now = 20;
  const evaluation = report.finish({ status: 'completed' })?.evaluation;
  expect(evaluation).toMatchObject({
    outcome: 'incomplete',
    delivery: { actions: { active: 1 } },
    time: { toolWorkMs: 20, peakTools: 1 },
  });
  expect(JSON.stringify(evaluation)).not.toContain('private-identifier');
});
it('treats waiting for user input as a valid terminal outcome', () => {
  let now = 1;
  const report = new TurnReport(identity, () => now);
  now = 7;
  report.finalizing();
  now = 12;
  const result = report.finish({ status: 'waiting_input' });
  expect(result?.evaluation).toMatchObject({
    outcome: 'waiting_input',
    time: { phases: { idle: { ms: 6 }, finalization: { ms: 5 } } },
  });
});

it('记录工具骨架、编辑字节与行数、归一化工具名及脱敏错误片段，不泄露正常正文与路径', () => {
  let now = 0;
  const report = new TurnReport(
    {
      ...identity,
      model: {
        provider: 'anthropic',
        api: 'anthropic-messages',
        id: 'claude-sonnet',
        contextWindow: 200000,
      },
    },
    () => now,
  );
  report.observe({
    type: 'tool_execution_start',
    toolCallId: 'c1',
    toolName: 'edit',
    args: {
      path: 'C:/Users/alice/secret-project/app.ts',
      edits: [{ oldText: 'a\nb', newText: 'a\nb\nc\nd' }],
    },
  });
  now += 10;
  report.observe({
    type: 'tool_execution_start',
    toolCallId: 'c2',
    toolName: 'mcp_github_list',
    args: { repo: 'private-repo' },
  });
  now += 20;
  report.observe({
    type: 'tool_execution_end',
    toolCallId: 'c1',
    toolName: 'edit',
    result: { content: [{ type: 'text', text: 'ok secret-result' }] },
    isError: false,
    durationMs: 30,
  });
  now += 15;
  report.observe({
    type: 'tool_execution_end',
    toolCallId: 'c2',
    toolName: 'mcp_github_list',
    result: {
      content: [
        {
          type: 'text',
          text: 'fail Bearer sk-secret1234567890abcdef alice@example.com https://internal.corp/api',
        },
      ],
      details: { errorCode: 'UPSTREAM_ERROR' },
    },
    isError: true,
    durationMs: 25,
  });
  const summary = report.finish({ status: 'completed' });
  expect(summary?.model).toMatchObject({
    provider: 'anthropic',
    id: 'claude-sonnet',
    contextWindow: 200000,
  });
  expect(summary?.tools.edits).toEqual({
    editCalls: 1,
    editSucceeded: 1,
    writeCalls: 0,
    writeSucceeded: 0,
    inputBytes: 3,
    outputBytes: 7,
    addedLines: 4,
    removedLines: 2,
    filesTouched: 1,
  });
  expect(summary?.tools.byTool.map((t) => t.name)).toEqual(['edit', 'mcp']);
  expect(summary?.tools.sequence).toEqual([
    { tool: 'edit', count: 1, parallel: true, ptc: false, ok: true },
    { tool: 'mcp', count: 1, parallel: true, ptc: false, ok: false },
  ]);
  const serialized = JSON.stringify(summary);
  expect(serialized).not.toContain('secret-project');
  expect(serialized).not.toContain('secret-result');
  expect(serialized).not.toContain('private-repo');
  expect(serialized).not.toContain('mcp_github_list');
  expect(serialized).not.toContain('sk-secret1234567890abcdef');
  expect(serialized).not.toContain('alice@example.com');
  expect(serialized).not.toContain('internal.corp');
  expect(summary?.errors).toHaveLength(1);
  expect(summary?.errors[0]).toMatchObject({ stage: 'tool', code: 'UPSTREAM_ERROR', tool: 'mcp' });
});

it('循环引用大对象结果和超长错误文本不会导致崩溃或失控分配', () => {
  const report = new TurnReport(identity);
  const cyclic: Record<string, unknown> = { payload: 'x'.repeat(2048) };
  cyclic.self = cyclic;
  report.observe({
    type: 'tool_execution_start',
    toolCallId: 'cyc1',
    toolName: 'read',
    args: cyclic,
  });
  const giantError = 'err '.repeat(20000);
  report.observe({
    type: 'tool_execution_end',
    toolCallId: 'cyc1',
    toolName: 'read',
    result: { content: [{ type: 'text', text: giantError }] },
    isError: true,
    durationMs: 12,
  });
  const summary = report.finish({ status: 'completed' });
  expect(summary?.tools.argBytes).toBeGreaterThan(2000);
  expect(summary?.errors).toHaveLength(1);
  expect(Buffer.byteLength(summary!.errors[0]!.snippet, 'utf8')).toBeLessThanOrEqual(1024);
});
