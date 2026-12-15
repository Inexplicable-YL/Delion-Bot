import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { toolAudit, recordApproval } from '../../../src/core/agent/tool-audit';
import { toolDiagnostics } from '../../../src/core/data/tool-diagnostics';
import { installCoreSchema } from '../host-mock';

it('并发子调用独立记录审批结果，诊断按会话隔离且保留父子关系', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = OFF');
  installCoreSchema(db);
  const audit = toolAudit('session-secret', () => db);
  const events: unknown[] = [];
  const listener = (event: unknown) => events.push(event);
  subscribe('delion.tool', listener);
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
    unsubscribe('delion.tool', listener);
    db.close();
  }
});
