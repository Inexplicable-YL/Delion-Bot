import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { channel } from 'node:diagnostics_channel';
import type { AgentSessionEvent } from '@earendil-works/pi-coding-agent';
import type { Approval, SqlDatabase } from '../../ports';
import { auditWriter } from '../../data/diagnostics/audit-writer';
import { TraceScope } from '../../data/diagnostics/trace';

const events = channel('nisyro.tool');

type Permission =
  | 'not_evaluated'
  | 'blocked'
  | 'allowed'
  | 'model'
  | 'grant'
  | 'approved'
  | 'denied'
  | 'cancelled'
  | 'unavailable';
interface Call {
  trace_id: string;
  tool_call_id: string;
  parent_tool_call_id: string | null;
  tool_name: string;
  started_at: number;
  child_count: number;
  permission: Permission;
  turn_id: string | null;
  attempt_id: string | null;
}

const current = new AsyncLocalStorage<Call>();

export function currentToolCall() {
  const call = current.getStore();
  return call && { toolCallId: call.tool_call_id, turnId: call.turn_id };
}

export function recordPermission(decision: 'blocked' | 'model' | 'grant') {
  const call = current.getStore();
  if (call) call.permission = decision;
}

export function recordApproval(result: Approval) {
  const call = current.getStore();
  if (call)
    call.permission = result.approved
      ? 'approved'
      : result.reason === 'rejected'
        ? 'denied'
        : result.reason;
  return result;
}

const knownErrors = new Set([
  'APPROVAL_REJECTED',
  'APPROVAL_UNAVAILABLE',
  'APPROVAL_CANCELLED',
  'PERMISSION_CHANGED',
  'PERMISSION_DENIED',
  'SANDBOX_DENIED',
  'SANDBOX_UNAVAILABLE',
  'SANDBOX_ESCALATION_REJECTED',
  'SANDBOX_ESCALATION_CANCELLED',
  'SANDBOX_ESCALATION_UNAVAILABLE',
  'BASH_TIMEOUT',
  'RUN_CODE_TIMEOUT',
  'PTC_PROGRAM_FAILED',
  'PTC_UNAWAITED_CALLS',
  'PTC_WORKER_EXIT',
  'TOOL_TIMEOUT',
  'USER_STEERED',
  'INVALID_INPUT',
  'NOT_CONFIGURED',
  'NOT_DISPATCHED',
  'UPSTREAM_ERROR',
  'TIMEOUT',
]);

function errorCode(result: unknown, permission: Permission) {
  if (result && typeof result === 'object' && 'details' in result) {
    const { details } = result;
    if (details && typeof details === 'object') {
      const error = 'error' in details ? details.error : undefined;
      const code =
        'errorCode' in details
          ? details.errorCode
          : error && typeof error === 'object' && 'code' in error
            ? error.code
            : undefined;
      if (typeof code === 'string' && knownErrors.has(code)) return code;
    }
  }
  if (permission === 'blocked') return 'PERMISSION_DENIED';
  if (permission === 'denied') return 'APPROVAL_REJECTED';
  if (permission === 'cancelled') return 'APPROVAL_CANCELLED';
  if (permission === 'unavailable') return 'APPROVAL_UNAVAILABLE';
  return permission === 'not_evaluated' ? 'TOOL_BLOCKED' : 'TOOL_ERROR';
}

export function toolAudit(
  sessionId: string,
  database: () => Pick<SqlDatabase, 'prepare'>,
  scope = new TraceScope(sessionId),
) {
  const active = new Map<string, Call>();
  const record = (call: Call, duration_ms: number, error_code: string | null) => {
    active.delete(call.tool_call_id);
    if (error_code === 'PERMISSION_DENIED') call.permission = 'blocked';
    if (error_code === 'SANDBOX_DENIED' || error_code === 'PERMISSION_CHANGED')
      call.permission = 'denied';
    events.publish({
      type: 'tool_execution_end',
      session_id: sessionId,
      ...call,
      duration_ms,
      error_code,
    });
    auditWriter.write({
      area: 'tool_audit',
      database,
      correlation: {
        sessionId,
        traceId: call.trace_id,
        ...(call.turn_id && { turnId: call.turn_id }),
      },
      sql: `INSERT INTO tool_audit (session_id, trace_id, tool_call_id, parent_tool_call_id,
          tool_name, started_at, duration_ms, child_count, permission, error_code, turn_id, attempt_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        sessionId,
        call.trace_id,
        call.tool_call_id,
        call.parent_tool_call_id,
        call.tool_name,
        call.started_at,
        duration_ms,
        call.child_count,
        call.permission,
        error_code,
        call.turn_id,
        call.attempt_id,
      ],
    });
  };
  return {
    execute<T>(id: string, run: () => T) {
      const call = active.get(id);
      if (!call) return run();
      call.permission = 'allowed';
      return current.run(call, run);
    },
    deny(id: string) {
      const call = active.get(id);
      if (call) call.permission = 'blocked';
    },
    observe(event: AgentSessionEvent) {
      if (event.type === 'agent_end') {
        const now = Date.now();
        for (const call of active.values())
          record(call, Math.max(0, now - call.started_at), 'TOOL_INTERRUPTED');
        return;
      }
      if (event.type === 'tool_execution_start') {
        const parent = event.parentToolCallId ? active.get(event.parentToolCallId) : undefined;
        if (parent) parent.child_count++;
        const call: Call = {
          trace_id: parent?.trace_id ?? randomUUID(),
          tool_call_id: event.toolCallId,
          parent_tool_call_id: event.parentToolCallId ?? null,
          tool_name: event.toolName,
          started_at: Date.now(),
          child_count: 0,
          permission: 'not_evaluated',
          turn_id: parent?.turn_id ?? scope.turnId ?? null,
          attempt_id: parent?.attempt_id ?? scope.attemptId ?? null,
        };
        active.set(event.toolCallId, call);
        events.publish({ type: event.type, session_id: sessionId, ...call });
      } else if (event.type === 'tool_execution_end') {
        const call = active.get(event.toolCallId);
        if (!call) return;
        const duration_ms = event.durationMs ?? Math.max(0, Date.now() - call.started_at);
        const error_code = event.isError ? errorCode(event.result, call.permission) : null;
        record(call, duration_ms, error_code);
      }
    },
  };
}
