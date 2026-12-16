import { randomUUID } from 'node:crypto';
import { hostPorts } from '../../ports';
import type { TaskNoticeDetails } from '../../protocol/agent';
import {
  taskHistory,
  type FinishedTask,
  type StartedTask,
  type StoredTask,
  type TaskNotice,
} from '../tasks';

interface StoredTaskRow {
  id: string;
  kind: FinishedTask['kind'];
  label: string;
  status: FinishedTask['status'];
  startedAt: number;
  finishedAt: number;
  exitCode: number | null;
  notified: number;
  collected: number;
  full_output_path: string | null;
}

interface LostTaskRow {
  session_id: string;
  task_id: string;
  kind: FinishedTask['kind'];
  label: string;
  started_at: number;
  log_path: string | null;
}

const database = () => hostPorts().database();
const sessionExists = (id: string) =>
  Boolean(database().prepare('SELECT 1 FROM sessions WHERE id=?').get(id));

export function recordTaskStart(sessionId: string, task: StartedTask): void {
  if (!sessionExists(sessionId)) return;
  database()
    .prepare(
      `INSERT INTO agent_tasks
        (session_id, task_id, kind, label, status, started_at, log_path)
       VALUES (?, ?, ?, ?, 'running', ?, ?)
       ON CONFLICT (session_id, task_id) DO UPDATE SET
         kind = excluded.kind, label = excluded.label, status = 'running',
         started_at = excluded.started_at, finished_at = NULL, exit_code = NULL,
         error = NULL, reply = NULL, notice = NULL,
         log_path = COALESCE(excluded.log_path, agent_tasks.log_path)`,
    )
    .run(sessionId, task.id, task.kind, task.label, task.startedAt, task.full_output_path ?? null);
}

export function recordTaskCompletion(sessionId: string, task: FinishedTask): void {
  if (!sessionExists(sessionId)) return;
  database()
    .prepare(
      `INSERT INTO agent_tasks
        (session_id, task_id, kind, label, status, started_at, finished_at, exit_code,
         notified, collected, log_path, error, reply, notice)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (session_id, task_id) DO UPDATE SET
         kind = excluded.kind, label = excluded.label, status = excluded.status,
         started_at = excluded.started_at, finished_at = excluded.finished_at,
         exit_code = excluded.exit_code, notified = excluded.notified,
         collected = excluded.collected,
         log_path = COALESCE(excluded.log_path, agent_tasks.log_path),
         error = excluded.error, reply = excluded.reply, notice = excluded.notice`,
    )
    .run(
      sessionId,
      task.id,
      task.kind,
      task.label,
      task.status,
      task.startedAt,
      task.finishedAt,
      task.exitCode ?? null,
      task.notified ? 1 : 0,
      task.collected ? 1 : 0,
      task.full_output_path ?? null,
      task.error ?? null,
      task.reply ?? null,
      task.notice ? JSON.stringify({ text: task.notice.text, details: task.notice.details }) : null,
    );
}

interface StoredTaskRecord {
  task_id: string;
  kind: StoredTask['kind'];
  label: string;
  status: StoredTask['status'];
  started_at: number;
  finished_at: number | null;
  exit_code: number | null;
  notified: number;
  collected: number;
  log_path: string | null;
  error: string | null;
  reply: string | null;
}

function storedTask(row: StoredTaskRecord): StoredTask {
  return {
    id: row.task_id,
    kind: row.kind,
    label: row.label,
    status: row.status,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    exitCode: row.exit_code,
    notified: row.notified === 1,
    collected: row.collected === 1,
    ...(row.log_path && { full_output_path: row.log_path }),
    ...(row.error && { error: row.error }),
    ...(row.reply !== null && { reply: row.reply }),
  };
}

const storedTaskColumns = `task_id, kind, label, status, started_at, finished_at, exit_code,
  notified, collected, log_path, error, reply`;

export function readStoredTask(sessionId: string, taskId: string): StoredTask | undefined {
  const row = database()
    .prepare(`SELECT ${storedTaskColumns} FROM agent_tasks WHERE session_id=? AND task_id=?`)
    .get(sessionId, taskId) as StoredTaskRecord | undefined;
  return row && storedTask(row);
}

export function listStoredTasks(sessionId: string): StoredTask[] {
  return (
    database()
      .prepare(
        `SELECT ${storedTaskColumns} FROM agent_tasks WHERE session_id=? ORDER BY started_at, task_id`,
      )
      .all(sessionId) as StoredTaskRecord[]
  ).map(storedTask);
}

export function updateTaskState(
  sessionId: string,
  taskId: string,
  state: { collected?: boolean; notified?: boolean },
): void {
  if (state.collected !== undefined)
    database()
      .prepare('UPDATE agent_tasks SET collected=? WHERE session_id=? AND task_id=?')
      .run(state.collected ? 1 : 0, sessionId, taskId);
  if (state.notified !== undefined)
    database()
      .prepare('UPDATE agent_tasks SET notified=? WHERE session_id=? AND task_id=?')
      .run(state.notified ? 1 : 0, sessionId, taskId);
}

export function markTaskNoticeDelivered(sessionId: string, details: TaskNoticeDetails): void {
  database()
    .prepare('UPDATE agent_tasks SET notified=1, notice=NULL WHERE session_id=? AND task_id=?')
    .run(sessionId, details.taskId);
}

export function pendingTaskNotices(sessionId: string): TaskNotice[] {
  const rows = database()
    .prepare(
      `SELECT notice FROM agent_tasks
       WHERE session_id=? AND notice IS NOT NULL AND notified=0 AND collected=0`,
    )
    .all(sessionId) as { notice: string }[];
  return rows.flatMap(({ notice }) => {
    try {
      const parsed = JSON.parse(notice) as { text?: unknown; details?: TaskNoticeDetails };
      return typeof parsed.text === 'string' && parsed.details
        ? [{ text: parsed.text, details: parsed.details }]
        : [];
    } catch {
      return [];
    }
  });
}

function lostTaskNotice(
  row: LostTaskRow,
  now: number,
): { text: string; details: TaskNoticeDetails; error: string } {
  const durationMs = Math.max(0, now - row.started_at);
  const error =
    'TASK_LOST_ON_STARTUP: The application exited before this task finished, so its final state was not recorded and the task was not restarted.';
  const details: TaskNoticeDetails = {
    taskId: row.task_id,
    kind: row.kind,
    label: row.label,
    status: 'failed',
    durationMs,
    noticeId: randomUUID(),
  };
  return {
    error,
    details,
    text: [
      `Background task finished (taskId: ${row.task_id})`,
      row.kind === 'bash'
        ? `Source: bash\nCommand: ${row.label}`
        : `Source: subagent\nTask: ${row.label}`,
      `Status: failed: ${error}`,
      `Duration: ${(durationMs / 1000).toFixed(1)}s`,
      ...(row.log_path
        ? [
            `full_output_path: ${row.log_path}`,
            'Stored output ends where the process stopped. Use read or grep with full_output_path to inspect it.',
          ]
        : []),
    ].join('\n'),
  };
}

export function recoverInterruptedTasks(now = Date.now()): number {
  const missing = database()
    .prepare(
      `SELECT session_id, task_id, kind, label, started_at, log_path
       FROM agent_tasks WHERE status='running'`,
    )
    .all() as LostTaskRow[];
  const update = database().prepare(
    `UPDATE agent_tasks
     SET status='failed', finished_at=?, error=?, notice=?, notified=0, collected=0
     WHERE session_id=? AND task_id=? AND status='running'`,
  );
  const recover = database().transaction(() => {
    let count = 0;
    for (const row of missing) {
      const notice = lostTaskNotice(row, now);
      count += (
        update.run(
          now,
          notice.error,
          JSON.stringify({ text: notice.text, details: notice.details }),
          row.session_id,
          row.task_id,
        ) as { changes: number }
      ).changes;
    }
    return count;
  });
  return recover();
}

export function sessionTaskHistory(sessionId: string) {
  const completed = (
    database()
      .prepare(
        `SELECT task_id AS id, kind, label, status, started_at AS startedAt,
                finished_at AS finishedAt, exit_code AS exitCode, notified, collected,
                log_path AS full_output_path
         FROM agent_tasks WHERE session_id = ? AND finished_at IS NOT NULL`,
      )
      .all(sessionId) as StoredTaskRow[]
  ).map((row) => ({
    id: row.id,
    kind: row.kind,
    label: row.label,
    status: row.status,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    exitCode: row.exitCode,
    notified: row.notified === 1,
    collected: row.collected === 1,
    ...(row.full_output_path && { full_output_path: row.full_output_path }),
  }));
  const tasks = [...completed, ...taskHistory(sessionId)];
  return [...new Map(tasks.map((task) => [task.id, task])).values()];
}
