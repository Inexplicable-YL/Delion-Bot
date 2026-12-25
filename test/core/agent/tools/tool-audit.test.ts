import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { DatabaseSync } from 'node:sqlite';
import { expect, it, vi } from 'vitest';
import { toolAudit, recordApproval } from '../../../../src/core/agent/tools/tool-audit';
import { toolDiagnostics } from '../../../../src/core/data/tool-diagnostics';
import { auditWriter } from '../../../../src/core/data/diagnostics/audit-writer';
import { queryTrace, TraceScope } from '../../../../src/core/data/diagnostics/trace';
import { installCoreSchema } from '../../host-mock';

it('并发子调用独立记录审批结果，诊断按会话隔离且保留父子关系', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = OFF');
  installCoreSchema(db);
  const audit = toolAudit('session-secret', () => db);
  const events: unknown[] = [];
  const listener = (event: unknown) => events.push(event);
  subscribe('nisyro.tool', listener);
  try {
    const root = { toolCallId: 'parent-secret', toolName: 'run_code' };
    audit.observe({ ...root, type: 'tool_execution_start', args: { code: 'source-secret' } });
    await audit.execute(root.toolCallId, () =>
      Promise.all(
        [true, false].map(async (approved) => {
          const child = {
            toolCallId: String(approved),
            toolName: 'connector-secret',
            parentToolCallId: root.toolCallId,
          };
          audit.observe({ ...child, type: 'tool_execution_start', args: {} });
          await audit.execute(child.toolCallId, async () => {
            await Promise.resolve();
            recordApproval(
              approved
                ? { approved: true }
                : { approved: false, reason: 'rejected', note: 'note-secret' },
            );
          });
          audit.observe({
            ...child,
            type: 'tool_execution_end',
            result: { details: { errorCode: 'error-secret' } },
            isError: !approved,
            durationMs: approved ? 10 : 101,
          });
        }),
      ),
    );
    audit.observe({
      ...root,
      type: 'tool_execution_end',
      result: {},
      isError: false,
      durationMs: 150,
    });
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'tool_execution_end',
        parent_tool_call_id: root.toolCallId,
        permission: 'denied',
      }),
    );
    expect(JSON.stringify(events)).not.toMatch(/source-secret|note-secret|error-secret/);
    expect(toolDiagnostics(db, 'another').calls).toHaveLength(0);
    const report = toolDiagnostics(db, 'session-secret');
    expect(report.metrics.other).toMatchObject({
      count: 2,
      duration_ms: [1, 0, 1, 0, 0, 0],
      permissions: { approved: 1, denied: 1 },
      errors: { APPROVAL_REJECTED: 1 },
    });
    expect(report.calls.find(({ tool }) => tool === 'run_code')).toMatchObject({
      duration_ms: 150,
      child_count: 2,
    });
    expect(JSON.stringify(report)).not.toContain('secret');
  } finally {
    unsubscribe('nisyro.tool', listener);
    db.close();
  }
});

it('accounts for interrupted children once and exports only known failure categories', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = OFF');
  installCoreSchema(db);
  try {
    const audit = toolAudit('session', () => db);
    const root = { toolCallId: 'program-secret', toolName: 'run_code' };
    const child = {
      toolCallId: 'child-secret',
      parentToolCallId: root.toolCallId,
      toolName: 'task_output',
    };
    audit.observe({ ...root, type: 'tool_execution_start', args: { code: 'script-secret' } });
    audit.observe({ ...child, type: 'tool_execution_start', args: { taskId: 'task-secret' } });
    audit.execute(child.toolCallId, () => {});
    audit.observe({
      ...root,
      type: 'tool_execution_end',
      result: { details: { errorCode: 'PTC_UNAWAITED_CALLS' } },
      isError: true,
    });
    audit.observe({ type: 'agent_end', messages: [], willRetry: false });
    audit.observe({
      ...child,
      type: 'tool_execution_end',
      result: { content: [{ type: 'text', text: 'late secret' }] },
      isError: false,
    });
    const report = toolDiagnostics(db, 'session');
    expect(report.calls).toHaveLength(2);
    expect(report.metrics.run_code?.errors).toEqual({ PTC_UNAWAITED_CALLS: 1 });
    expect(report.metrics.task_output?.errors).toEqual({ TOOL_INTERRUPTED: 1 });
    expect(report.calls.find((call) => call.tool === 'task_output')?.parent_tool_call_id).toBe(
      report.calls.find((call) => call.tool === 'run_code')?.tool_call_id,
    );
    expect(JSON.stringify(report)).not.toContain('secret');
  } finally {
    db.close();
  }
});

it('links a tool call to its turn and request, and stores it after a failed write', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = OFF');
  installCoreSchema(db);
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  let available = false;
  const scope = new TraceScope('session', () => 'turn');
  scope.attemptId = 'request';
  try {
    const audit = toolAudit(
      'session',
      () => {
        if (!available) throw Object.assign(new Error('locked'), { code: 'SQLITE_BUSY' });
        return db;
      },
      scope,
    );
    const call = { toolCallId: 'call', toolName: 'read' };
    audit.observe({ ...call, type: 'tool_execution_start', args: {} });
    expect(() =>
      audit.observe({
        ...call,
        type: 'tool_execution_end',
        result: {},
        isError: false,
        durationMs: 1,
      }),
    ).not.toThrow();
    expect(queryTrace(db, { sessionId: 'session' }).total).toBe(0);
    available = true;
    auditWriter.flush();
    expect(queryTrace(db, { sessionId: 'session', turnId: 'turn' }).entries).toMatchObject([
      { kind: 'tool', id: 'call', parentId: 'request', turnId: 'turn' },
    ]);
  } finally {
    error.mockRestore();
    db.close();
  }
});
