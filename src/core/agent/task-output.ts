import type { readLog } from './task-log';

type OutputPage = ReturnType<typeof readLog>;

interface TaskOutput {
  taskId: string;
  status: string;
  notified: boolean;
  collected: boolean;
  output?: OutputPage;
  log?: string;
  outputTruncated?: boolean;
  reply?: string | null;
}

export function taskOutputResult(task: TaskOutput, format: 'json' | 'text' = 'text') {
  const { output, log, reply } = task;
  const hasMore = Boolean(output && output.end < output.size);
  const truncated = Boolean(task.outputTruncated || hasMore);
  const details = truncated ? { truncated } : undefined;
  if (format === 'json') {
    const result = {
      taskId: task.taskId,
      status: task.status,
      notified: task.notified,
      collected: task.collected,
      output_truncated: task.outputTruncated ?? false,
      truncated,
      ...(output
        ? {
            full_output_path: log!,
            output: output.text,
            offset: output.start,
            nextOffset: output.end,
            size: output.size,
            hasMore,
          }
        : reply != null
          ? { reply }
          : {}),
    };
    return {
      content: [{ type: 'text' as const, text: JSON.stringify(result) }],
      structuredContent: result,
      details,
    };
  }
  const lines = [
    'Status: ' + task.status,
    'notified: ' + task.notified,
    'collected: ' + task.collected,
  ];
  if (output) {
    lines.push(
      'full_output_path: ' + log,
      `Output (bytes ${output.start}\u2013${output.end} of ${output.size}):`,
      output.text || '(no output)',
    );
    if (task.outputTruncated)
      lines.push(`Output log was truncated. Retained ${output.size} bytes.`);
    lines.push('nextOffset: ' + output.end);
  } else if (reply) lines.push('Final reply:\n' + reply);
  return { content: [{ type: 'text' as const, text: lines.join('\n') }], details };
}
