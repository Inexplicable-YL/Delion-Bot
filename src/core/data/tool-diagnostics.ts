import type { SqlDatabase } from '../ports';

const builtin = new Set([
  'run_code',
  'save_run_code_script',
  'read',
  'write',
  'edit',
  'ls',
  'find',
  'grep',
  'delete',
  'command',
  'web_search',
  'web_fetch',
  'tool_search',
  'mcp_invoke',
  'task',
  'task_list',
  'task_output',
  'task_stop',
  'session_search',
  'session_read',
  'recall_output',
  'mkdir',
  'read_skill',
  'ask_user',
  'todo_write',
  'todo_read',
  'get_goal',
  'update_goal',
  'exit_plan_mode',
  'nisyro',
]);

interface AuditRow {
  trace_id: string;
  tool_call_id: string;
  parent_tool_call_id: string | null;
  tool_name: string;
  duration_ms: number;
  child_count: number;
  permission: string;
  error_code: string | null;
}

export const anonymousToolName = (name: string) => (builtin.has(name) ? name : 'other');

export function toolSummary(db: Pick<SqlDatabase, 'prepare'>, since: number) {
  const rows = db
    .prepare(
      `SELECT tool_name AS tool, permission, error_code AS error, COUNT(*) AS count,
         SUM(duration_ms) AS totalMs, MAX(duration_ms) AS longestMs
       FROM tool_audit WHERE started_at >= ? GROUP BY tool_name, permission, error_code`,
    )
    .all(since) as {
    tool: string;
    permission: string;
    error: string | null;
    count: number;
    totalMs: number;
    longestMs: number;
  }[];
  const groups = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    const tool = anonymousToolName(row.tool);
    const key = JSON.stringify([tool, row.permission, row.error]);
    const group = groups.get(key);
    if (!group) {
      groups.set(key, { ...row, tool });
      continue;
    }
    group.count += row.count;
    group.totalMs += row.totalMs;
    group.longestMs = Math.max(group.longestMs, row.longestMs);
  }
  return [...groups.values()].sort((left, right) => right.count - left.count);
}

export function toolDiagnostics(db: Pick<SqlDatabase, 'prepare'>, session: string) {
  const rows = db
    .prepare(
      `SELECT trace_id, tool_call_id, parent_tool_call_id, tool_name, duration_ms, child_count, permission, error_code
    FROM tool_audit WHERE session_id=? ORDER BY started_at, rowid`,
    )
    .all(session) as AuditRow[];
  const ids = new Map<string, number>();
  const bounds = [10, 100, 1000, 10000, 60000];
  const metrics = new Map<
    string,
    {
      count: number;
      duration_ms: number[];
      errors: Record<string, number>;
      permissions: Record<string, number>;
    }
  >();
  let programs = 0;
  let children = 0;
  const alias = (trace: string, id: string) => {
    const key = `${trace}:${id}`;
    if (!ids.has(key)) ids.set(key, ids.size + 1);
    return ids.get(key)!;
  };
  const calls = rows.map((row) => {
    const tool = anonymousToolName(row.tool_name);
    const { duration_ms, child_count, permission, error_code } = row;
    if (tool === 'run_code') {
      programs++;
      children += child_count;
    }
    let metric = metrics.get(tool);
    if (!metric) {
      metric = {
        count: 0,
        duration_ms: Array<number>(bounds.length + 1).fill(0),
        errors: {},
        permissions: {},
      };
      metrics.set(tool, metric);
    }
    metric.count++;
    const bucket = bounds.filter((limit) => duration_ms > limit).length;
    metric.duration_ms[bucket] = metric.duration_ms[bucket]! + 1;
    metric.permissions[permission] = (metric.permissions[permission] ?? 0) + 1;
    if (error_code) metric.errors[error_code] = (metric.errors[error_code] ?? 0) + 1;
    return {
      tool_call_id: alias(row.trace_id, row.tool_call_id),
      parent_tool_call_id:
        row.parent_tool_call_id === null ? null : alias(row.trace_id, row.parent_tool_call_id),
      tool,
      duration_ms,
      child_count,
      permission,
      error_code,
    };
  });
  return {
    programs,
    children,
    duration_bucket_bounds_ms: bounds,
    metrics: Object.fromEntries(metrics),
    calls,
  };
}
