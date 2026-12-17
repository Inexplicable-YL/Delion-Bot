import type { SubagentDetails, WorkspaceChat } from '../../../../core/protocol/agent';
import type { BackgroundTaskItem } from '../../../../ui/agent/BackgroundTasks';

export function messageTasks(messages: WorkspaceChat['messages']): BackgroundTaskItem[] {
  const tasks: BackgroundTaskItem[] = [];
  for (const message of messages) {
    for (const result of message.toolResults ?? []) {
      if (result.name !== 'task') continue;
      const details = result.output?.details as SubagentDetails | undefined;
      if (!details || details.status === 'running') continue;
      const input = result.input as { description: string };
      tasks.push({
        id: details.taskId,
        kind: 'subagent',
        label: input.description,
        status: details.status,
        startedAt: result.startedAt,
        finishedAt: result.finishedAt,
      });
    }
    const task = message.task;
    if (task) {
      const finishedAt = message.startedAt;
      tasks.push({
        id: task.taskId,
        kind: task.kind,
        label: task.label,
        status: task.status,
        startedAt: finishedAt === undefined ? undefined : finishedAt - task.durationMs,
        finishedAt,
        durationMs: task.durationMs,
        exitCode: task.exitCode,
      });
    }
  }
  return tasks;
}

export function sessionTasks(
  chat: WorkspaceChat,
  history: BackgroundTaskItem[] = [],
  taskHistory: BackgroundTaskItem[] = [],
  clearedBefore: Partial<Record<BackgroundTaskItem['kind'], number>> = {},
): BackgroundTaskItem[] {
  const tasks = new Map<string, BackgroundTaskItem>();
  for (const task of history) tasks.set(task.id, task);
  for (const task of messageTasks(chat.messages)) tasks.set(task.id, task);
  for (const task of taskHistory) tasks.set(task.id, task);
  for (const task of chat.tasks ?? []) tasks.set(task.id, { ...task, status: 'running' });
  return [...tasks.values()]
    .filter((task) => {
      const cutoff = clearedBefore[task.kind];
      return (
        cutoff === undefined ||
        task.status === 'running' ||
        (task.finishedAt ?? task.startedAt ?? 0) > cutoff
      );
    })
    .sort(
      (a, b) =>
        Number(b.status === 'running') - Number(a.status === 'running') ||
        (b.startedAt ?? 0) - (a.startedAt ?? 0),
    );
}
