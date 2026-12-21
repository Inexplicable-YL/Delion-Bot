import { llmModelSettings } from '../../protocol/llm-models';
import { usableLlmProviders } from '../model/providers';
import { taskResultFacts } from '../tools/execution-facts';
import { pendingTaskRead } from './program-reads';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { StoredTask, TaskParent } from './tasks';

const maxListBytes = 32 * 1024;
const maxPreviewLength = 512;

function preview(value: string) {
  if (value.length <= maxPreviewLength) return value;
  const head = value.slice(0, 384).replace(/[\ud800-\udbff]$/, '');
  const tail = value.slice(-125).replace(/^[\udc00-\udfff]/, '');
  return head + '...' + tail;
}

type ListedTask = {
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
  errorCode?: string;
  timedOut?: boolean;
};

type TaskCursor = Pick<ListedTask, 'startedAt' | 'taskId'>;
function newestFirst(a: TaskCursor, b: TaskCursor) {
  return b.startedAt - a.startedAt || a.taskId.localeCompare(b.taskId);
}

export function taskList(
  parent: TaskParent,
  liveTasks: (taskId?: string) => ListedTask[],
  describe: (task: StoredTask) => string,
): ToolDefinition {
  return {
    name: 'task_list',
    label: 'task_list',
    description:
      'List this session’s running and finished background tasks without reading outputs or changing delivery state. Use taskId to inspect a known task. Set unreadOnly to find finished results not yet collected, including those already notified. notified filters by completion notification delivery. collected means task_output read the completed result, suppressing any undelivered notification. previewTruncated marks shortened labels or status text. output_truncated describes the stored log. Pass nextCursor as cursor with the same filters when collecting results between pages. Use offset for a fixed list. Use read or grep with full_output_path. Use ls or find on its parent directory to inspect this session’s logs.',
    parameters: {
      type: 'object',
      properties: {
        taskId: { type: 'string', minLength: 1 },
        models: {
          type: 'boolean',
          description:
            'List available subagent models and effort levels instead of tasks. Page with offset and limit.',
        },
        unreadOnly: { type: 'boolean' },
        notified: { type: 'boolean' },
        state: { type: 'string', enum: ['running', 'completed', 'failed', 'stopped'] },
        kind: { type: 'string', enum: ['bash', 'subagent'] },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        offset: { type: 'integer', minimum: 0 },
        cursor: {
          type: 'object',
          properties: { startedAt: { type: 'integer' }, taskId: { type: 'string', minLength: 1 } },
          required: ['startedAt', 'taskId'],
        },
      },
    } as ToolDefinition['parameters'],
    async execute(
      _id,
      {
        taskId,
        models,
        unreadOnly,
        notified,
        state,
        kind,
        cursor,
        offset = 0,
        limit = 50,
      }: {
        taskId?: string;
        models?: boolean;
        unreadOnly?: boolean;
        notified?: boolean;
        state?: StoredTask['status'];
        kind?: StoredTask['kind'];
        cursor?: TaskCursor;
        offset?: number;
        limit?: number;
      },
    ) {
      if (cursor && offset) throw new Error('Use either cursor or offset, not both.');
      if (models) {
        const choices = usableLlmProviders().flatMap((provider) =>
          provider.models.map((model) => {
            const { effortLevels, effort } = llmModelSettings(provider, model);
            return {
              model: `${provider.id}/${model}`,
              provider: provider.name,
              effortLevels,
              defaultEffort: effort,
            };
          }),
        );
        const page = choices.slice(offset, offset + limit);
        const nextOffset = offset + page.length;
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                models: page,
                ...(nextOffset < choices.length && { nextOffset }),
              }),
            },
          ],
          details: undefined,
        };
      }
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
          ...(task.errorCode && { errorCode: task.errorCode }),
          ...(task.timedOut && { timedOut: true }),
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
        .map((task) =>
          pendingTaskRead(task.taskId)?.collected ? { ...task, collected: true } : task,
        )
        .filter(
          (task) =>
            (!kind || task.kind === kind) &&
            (!state || task.state === state) &&
            (notified === undefined || task.notified === notified) &&
            (!unreadOnly || (task.state !== 'running' && !task.collected)),
        )
        .sort(newestFirst);
      const first = cursor ? listed.findIndex((task) => newestFirst(task, cursor) > 0) : offset;
      const start = first < 0 ? listed.length : first;
      const page = [];
      let available = maxListBytes - 256;
      for (const task of listed.slice(start, start + limit)) {
        const label = preview(task.label);
        const status = preview(task.status);
        const row =
          label === task.label && status === task.status
            ? task
            : { ...task, label, status, previewTruncated: true };
        const size = Buffer.byteLength(JSON.stringify(row)) + 1;
        if (page.length && size > available) break;
        page.push(row);
        available -= size;
      }
      const nextOffset = start + page.length;
      const more = nextOffset < listed.length;

      const last = page.at(-1);
      const result =
        !cursor && offset === 0 && !more
          ? page
          : {
              tasks: page,
              total: listed.length,
              ...(more &&
                last && {
                  nextOffset,
                  nextCursor: { startedAt: last.startedAt, taskId: last.taskId },
                }),
            };
      const truncated =
        more || page.some((task) => task.output_truncated || 'previewTruncated' in task);
      const task = taskId && last ? taskResultFacts({ ...last, status: last.state }) : undefined;
      const taskPage =
        !taskId && page.length
          ? page.map((row) => taskResultFacts({ ...row, status: row.state }))
          : undefined;
      return {
        content: [{ type: 'text', text: JSON.stringify(result) }],
        details:
          truncated || task || taskPage
            ? {
                ...(truncated && { truncated }),
                ...(task && { task }),
                ...(taskPage && { taskPage }),
              }
            : undefined,
      };
    },
  };
}
