import { hostPorts } from '../../ports';
import { taskHistory, type FinishedTask } from '../tasks';

export function recordTaskCompletion(sessionId: string, task: FinishedTask): void {
  hostPorts()
    .database()
    .prepare(
      `INSERT INTO agent_task_history
        (session_id, task_id, kind, label, status, started_at, finished_at, exit_code)
       SELECT id, ?, ?, ?, ?, ?, ?, ? FROM sessions WHERE id = ?
       ON CONFLICT (session_id, task_id) DO UPDATE SET
         kind = excluded.kind, label = excluded.label, status = excluded.status,
         started_at = excluded.started_at, finished_at = excluded.finished_at,
         exit_code = excluded.exit_code`,
    )
    .run(
      task.id,
      task.kind,
      task.label,
      task.status,
      task.startedAt,
      task.finishedAt,
      task.exitCode ?? null,
      sessionId,
    );
}

export function sessionTaskHistory(sessionId: string) {
  const completed = hostPorts()
    .database()
    .prepare(
      `SELECT task_id AS id, kind, label, status, started_at AS startedAt,
              finished_at AS finishedAt, exit_code AS exitCode
       FROM agent_task_history WHERE session_id = ?`,
    )
    .all(sessionId) as FinishedTask[];
  const tasks = [...completed, ...taskHistory(sessionId)];
  return [...new Map(tasks.map((task) => [task.id, task])).values()];
}
