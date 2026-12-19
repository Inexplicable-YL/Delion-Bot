import { taskResultFacts } from '../tools/execution-facts';
import { existsSync } from 'node:fs';
import { pendingTaskRead, recordTaskRead } from './program-reads';
import type { SubagentProgressView } from './subagent-progress';
import type { TaskStatus } from '../../protocol/agent';
import { replyPage, readLog, taskPageBytes } from './task-log';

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
  reply?: string | null;
  offset?: number;
  limit?: number;
  pageBudget?: { bytes: number; json: boolean };
}

export function readTaskOutput(
  task: Omit<TaskOutput, 'output' | 'offset' | 'limit'> & { cursor?: number },
  params: { offset?: number; limit?: number; format?: 'json' | 'text'; window?: number },
  apply: Parameters<typeof recordTaskRead>[2],
) {
  const pending = pendingTaskRead(task.taskId);
  const running = task.status === 'running' || task.status === 'stopping';
  const log = task.kind === 'bash' ? task.log : undefined;
  const window = Math.max(2048, Math.min(taskPageBytes + 1024, params.window ?? Infinity));
  const pageBudget = { bytes: window - 1024, json: params.format === 'json' };
  const output =
    log && existsSync(log)
      ? readLog(
          log,
          params.offset ?? pending?.cursor ?? task.cursor,
          params.limit,
          running && !task.outputTruncated,
          pageBudget,
        )
      : undefined;
  const collect = !running && (!log || Boolean(output));
  const result = taskOutputResult(
    {
      ...task,
      output,
      offset: params.offset,
      limit: params.limit,
      pageBudget,
      collected: collect || pending?.collected || task.collected,
    },
    params.format,
  );
  recordTaskRead(
    task.taskId,
    {
      ...(output && params.offset === undefined && { cursor: output.end }),
      ...(collect && { collected: true }),
    },
    apply,
  );
  return result;
}

export function taskOutputResult(task: TaskOutput, format: 'json' | 'text' = 'text') {
  const { output, log, reply } = task;
  const report =
    task.kind === 'subagent' && reply != null
      ? replyPage(reply, task.offset, task.limit, task.pageBudget)
      : undefined;
  const page = output ?? report;
  const hasMore = Boolean(page && page.end < page.size);
  const outputUnavailable = task.kind === 'bash' && Boolean(log) && !output;
  const truncated = Boolean(task.outputTruncated || hasMore || outputUnavailable);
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
      ...(page && { offset: page.start, nextOffset: page.end, size: page.size, hasMore }),
      ...(output && { full_output_path: log!, output: output.text }),
      ...(report && { reply: report.text }),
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
  if (output) {
    lines.push(
      'full_output_path: ' + log,
      `Output (bytes ${output.start}\u2013${output.end} of ${output.size}):`,
      output.text || '(no output)',
    );
    if (task.outputTruncated)
      lines.push(`Output log was truncated. Retained ${output.size} bytes.`);
    lines.push('nextOffset: ' + output.end);
  } else if (report) {
    lines.push('Final reply:\n' + report.text);
    if (hasMore || report.start > 0)
      lines.push(
        `Reply bytes ${report.start}-${report.end} of ${report.size}`,
        `nextOffset: ${report.end}`,
      );
  }
  return { content: [{ type: 'text' as const, text: lines.join('\n') }], details };
}
