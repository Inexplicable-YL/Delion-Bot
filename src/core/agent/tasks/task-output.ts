import { taskResultFacts } from '../tools/execution-facts';
import { existsSync } from 'node:fs';
import { pendingTaskRead, recordTaskRead } from './program-reads';
import type { SubagentProgressView } from './subagent-progress';
import type { TaskStatus } from '../../protocol/agent';
import { replyPage, readLog, taskPageBytes } from './task-log';
import { inspectTaskPage, type TaskInspection } from './task-inspection';

type OutputPage = ReturnType<typeof readLog>;

interface TaskOutput {
  taskId: string;
  progress?: SubagentProgressView;
  status: TaskStatus | 'stopping';
  statusText: string;
  kind: 'bash' | 'subagent';
  exitCode?: number | null;
  error?: string | null;
  errorCode?: string;
  timedOut?: boolean;
  waitTimedOut?: boolean;
  startedAt: number;
  finishedAt?: number | null;
  notified: boolean;
  collected: boolean;
  output?: OutputPage;
  log?: string;
  outputTruncated?: boolean;
  inspection?: TaskInspection;
}

export async function readTaskOutput(
  task: Omit<TaskOutput, 'output' | 'inspection'> & { cursor?: number; reply?: string | null },
  params: {
    offset?: number;
    limit?: number;
    format?: 'json' | 'text';
    window?: number;
    query?: string;
    tail?: boolean;
    signal?: AbortSignal;
  },
  apply: Parameters<typeof recordTaskRead>[2],
) {
  const pending = pendingTaskRead(task.taskId);
  const running = task.status === 'running' || task.status === 'stopping';
  const log = task.kind === 'bash' ? task.log : undefined;
  const window = Math.max(2048, Math.min(taskPageBytes + 1024, params.window ?? Infinity));
  const pageBudget = { bytes: window - 1024, json: params.format === 'json' };
  const growing = running && !task.outputTruncated;
  const availableLog = log && existsSync(log) ? log : undefined;
  const reply = task.kind === 'subagent' ? task.reply : undefined;
  if (params.query !== undefined || params.tail) {
    const source = availableLog ?? (reply != null ? Buffer.from(reply) : undefined);
    const inspected =
      source !== undefined ? await inspectTaskPage(source, params, growing, pageBudget) : undefined;
    return taskOutputResult(
      {
        ...task,
        output: inspected?.page,
        inspection: inspected?.inspection,
        collected: pending?.collected || task.collected,
      },
      params.format,
    );
  }
  const output = availableLog
    ? readLog(
        availableLog,
        params.offset ?? pending?.cursor ?? task.cursor,
        params.limit,
        growing,
        pageBudget,
      )
    : reply != null
      ? replyPage(reply, params.offset, params.limit, pageBudget)
      : undefined;
  const collect = !running && (!log || Boolean(output));
  const result = taskOutputResult(
    {
      ...task,
      output,
      collected: collect || pending?.collected || task.collected,
    },
    params.format,
  );
  recordTaskRead(
    task.taskId,
    {
      ...(availableLog && output && params.offset === undefined && { cursor: output.end }),
      ...(collect && { collected: true }),
    },
    apply,
  );
  return result;
}

export function taskOutputResult(task: TaskOutput, format: 'json' | 'text' = 'text') {
  const { output: page, log, inspection } = task;
  const hasMore = Boolean(page && (inspection?.tail ? page.start > 0 : page.end < page.size));
  const outputUnavailable = task.kind === 'bash' && Boolean(log) && !page;
  const truncated = Boolean(
    task.outputTruncated ||
    hasMore ||
    outputUnavailable ||
    inspection?.nextMatchOffset !== undefined,
  );
  const cursors = {
    ...inspection,
    ...(page && inspection?.tail && hasMore && { previousOffset: page.start }),
    ...(page && !inspection?.tail && inspection?.matched !== false && { nextOffset: page.end }),
  };
  const details = {
    task: taskResultFacts(task),
    ...(truncated && { truncated }),
  };
  if (format === 'json') {
    const result = {
      taskId: task.taskId,
      ...(task.progress && { progress: task.progress }),
      status: task.status,
      kind: task.kind,
      startedAt: task.startedAt,
      ...(task.finishedAt != null && {
        finishedAt: task.finishedAt,
        durationMs: Math.max(0, task.finishedAt - task.startedAt),
      }),
      ...(task.exitCode != null && { exitCode: task.exitCode }),
      ...(task.error && { error: task.error }),
      ...(task.errorCode && { errorCode: task.errorCode }),
      ...(task.timedOut && { timedOut: true }),
      waitTimedOut: task.waitTimedOut ?? false,
      notified: task.notified,
      collected: task.collected,
      ...(outputUnavailable && { outputUnavailable: true }),
      output_truncated: task.outputTruncated ?? false,
      truncated,
      ...(page && { offset: page.start, size: page.size, hasMore, ...cursors }),
      ...(page && task.kind === 'bash' && { full_output_path: log!, output: page.text }),
      ...(page && task.kind === 'subagent' && { reply: page.text }),
    };
    return {
      content: [{ type: 'text' as const, text: JSON.stringify(result) }],
      structuredContent: result,
      details,
    };
  }
  const lines = [
    'Status: ' + task.statusText,
    ...(task.errorCode ? ['Error code: ' + task.errorCode] : []),
    ...(task.timedOut ? ['Command execution timed out.'] : []),
    ...(task.waitTimedOut ? ['Wait timed out. The task is still running.'] : []),
    'notified: ' + task.notified,
    'collected: ' + task.collected,
  ];
  if (task.progress) {
    const { completed, failed, active, interrupted } = task.progress;
    lines.push(
      `Tools: ${completed} completed, ${failed} failed, ${interrupted} interrupted, ${active.length} active.`,
    );
    if (active.length) lines.push('Active tools: ' + active.join(', '));
  }
  if (outputUnavailable)
    lines.push('The command log is unavailable. The reported task status is still valid.');
  if (page) {
    if (task.kind === 'bash') lines.push('full_output_path: ' + log);
    if (inspection?.matched !== false) {
      if (task.kind === 'bash')
        lines.push(
          `Output (bytes ${page.start}\u2013${page.end} of ${page.size}):`,
          page.text || '(no output)',
        );
      else {
        lines.push('Final reply:\n' + page.text);
        if (hasMore || page.start > 0 || inspection)
          lines.push(`Reply bytes ${page.start}-${page.end} of ${page.size}`);
      }
    }
    if (task.outputTruncated) lines.push(`Output log was truncated. Retained ${page.size} bytes.`);
    if (task.kind === 'bash' || hasMore || page.start > 0 || inspection)
      for (const [key, value] of Object.entries(cursors)) lines.push(key + ': ' + value);
  }
  return { content: [{ type: 'text' as const, text: lines.join('\n') }], details };
}
