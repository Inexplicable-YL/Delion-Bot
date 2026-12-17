import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { StoredTask, TaskParent } from './tasks';

export type ListedTask = {
  taskId: string;
  state: StoredTask['status'];
  startedAt: number;
  finishedAt?: number;
  kind: StoredTask['kind'];
  label: string;
  notified: boolean;
  collected: boolean;
  full_output_path?: string;
  output_truncated?: boolean;
  status: string;
  exitCode?: number;
};

export function taskList(
  parent: TaskParent,
  liveTasks: (taskId?: string) => ListedTask[],
  describe: (task: StoredTask) => string,
): ToolDefinition {
  return {
    name: 'task_list',
    label: 'task_list',
    description:
      'List this session’s running and finished background tasks without reading outputs or changing delivery state. Use taskId to inspect a known task. Set unreadOnly to find finished results not yet collected, including those already notified. notified filters by completion notification delivery. collected means task_output read the completed result, suppressing any undelivered notification. output_truncated describes the stored log, not the notification preview. Use read or grep with full_output_path. Use ls or find on its parent directory to inspect this session’s logs.',
    parameters: {
      type: 'object',
      properties: {
        taskId: { type: 'string', minLength: 1 },
        unreadOnly: { type: 'boolean' },
        notified: { type: 'boolean' },
        state: { type: 'string', enum: ['running', 'completed', 'failed', 'stopped'] },
        kind: { type: 'string', enum: ['bash', 'subagent'] },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        offset: { type: 'integer', minimum: 0 },
      },
    } as ToolDefinition['parameters'],
    async execute(
      _id,
      {
        taskId,
        unreadOnly,
        notified,
        state,
        kind,
        offset = 0,
        limit = 50,
      }: {
        taskId?: string;
        unreadOnly?: boolean;
        notified?: boolean;
        state?: StoredTask['status'];
        kind?: StoredTask['kind'];
        offset?: number;
        limit?: number;
      },
    ) {
      const live = liveTasks(taskId);
      const liveIds = new Set(live.map((task) => task.taskId));
      const records =
        taskId !== undefined && liveIds.has(taskId) ? [] : (parent.listTaskRecords?.(taskId) ?? []);
      const stored = records
        .filter((task) => !liveIds.has(task.id) && (taskId === undefined || task.id === taskId))
        .map((task): ListedTask => ({
          taskId: task.id,
          state: task.status,
          startedAt: task.startedAt,
          ...(task.finishedAt != null && { finishedAt: task.finishedAt }),
          ...(task.exitCode != null && { exitCode: task.exitCode }),
          kind: task.kind,
          label: task.label,
          notified: task.notified,
          collected: task.collected,
          ...(task.full_output_path && {
            full_output_path: task.full_output_path,
            output_truncated: task.outputTruncated,
          }),
          status: describe(task),
        }));
      const listed = [...live, ...stored]
        .filter(
          (task) =>
            (!kind || task.kind === kind) &&
            (!state || task.state === state) &&
            (notified === undefined || task.notified === notified) &&
            (!unreadOnly || (task.state !== 'running' && !task.collected)),
        )
        .sort((a, b) => b.startedAt - a.startedAt || a.taskId.localeCompare(b.taskId));
      const page = listed.slice(offset, offset + limit);
      const nextOffset = offset + page.length;
      const more = nextOffset < listed.length;

      const result =
        offset === 0 && !more
          ? page
          : { tasks: page, total: listed.length, ...(more && { nextOffset }) };
      const truncated = more || page.some((task) => task.output_truncated);
      return {
        content: [{ type: 'text', text: JSON.stringify(result) }],
        details: truncated ? { truncated } : undefined,
      };
    },
  };
}
