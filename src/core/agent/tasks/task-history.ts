import { t as i18nT } from '../../protocol/i18n';
import { randomUUID } from 'node:crypto';
import { hostPorts } from '../../ports';
import { countDiagnostic } from '../../data/diagnostics/health';
import { errorCode } from '../../data/diagnostics/redact';
import { helperSession } from '../../remote/helper';
import type { RemoteTarget } from '../../remote/transport';
import type { TaskNoticeDetails } from '../../protocol/agent';
import {
  processStartTime,
  removeTaskOutput,
  stopProcessTree,
  taskHistory,
  type FinishedTask,
  type StartedTask,
  type StoredTask,
  type TaskNotice,
} from './tasks';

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
  pid: number | null;
  process_start: string | null;
  remote_target: string | null;
}

const database = () => hostPorts().database();
const sessionExists = (id: string) =>
  Boolean(database().prepare('SELECT 1 FROM sessions WHERE id=?').get(id));
const parseRemoteTarget = (value: string | null): RemoteTarget | undefined => {
  if (!value) return undefined;
  try {
    const target = JSON.parse(value) as Partial<RemoteTarget>;
    return typeof target.host === 'string' && target.host
      ? {
          host: target.host,
          ...(typeof target.port === 'number' && { port: target.port }),
          ...(typeof target.credentialRef === 'string' &&
            /^[a-f0-9]{64}$/.test(target.credentialRef) && { credentialRef: target.credentialRef }),
          ...(typeof target.keyPath === 'string' && { keyPath: target.keyPath }),
        }
      : undefined;
  } catch {
    return undefined;
  }
};
const remoteCleanup = new Set<string>();

export function recordTaskStart(sessionId: string, task: StartedTask): void {
  if (!sessionExists(sessionId)) return;
  database()
    .prepare(
      `INSERT INTO agent_tasks
        (session_id, task_id, kind, label, status, started_at, log_path, pid, process_start,
         cursor, output_truncated, remote_target, cleanup_pending)
       VALUES (?, ?, ?, ?, 'running', ?, ?, ?, ?, ?, ?, ?, 0)
       ON CONFLICT (session_id, task_id) DO UPDATE SET
         kind = excluded.kind, label = excluded.label, status = 'running',
         started_at = excluded.started_at, finished_at = NULL, exit_code = NULL,
         error = NULL, error_code = NULL, timed_out = 0, reply = NULL, notice = NULL, notified = 0, collected = 0,
         cursor = excluded.cursor, output_truncated = excluded.output_truncated, pid = excluded.pid,
         process_start = excluded.process_start,
         remote_target = excluded.remote_target, cleanup_pending = 0,
         log_path = COALESCE(excluded.log_path, agent_tasks.log_path)`,
    )
    .run(
      sessionId,
      task.id,
      task.kind,
      task.label,
      task.startedAt,
      task.full_output_path ?? null,
      task.processId ?? null,
      task.processStart ?? null,
      task.cursor ?? 0,
      task.outputTruncated ? 1 : 0,
      task.remoteTarget ? JSON.stringify(task.remoteTarget) : null,
    );
}

export function recordTaskCompletion(sessionId: string, task: FinishedTask): void {
  if (!sessionExists(sessionId)) return;
  database()
    .prepare(
      `INSERT INTO agent_tasks
        (session_id, task_id, kind, label, status, started_at, finished_at, exit_code,
         notified, collected, log_path, error, error_code, timed_out, reply, notice, cursor, output_truncated)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (session_id, task_id) DO UPDATE SET
         kind = excluded.kind, label = excluded.label, status = excluded.status,
         started_at = excluded.started_at, finished_at = excluded.finished_at,
         exit_code = excluded.exit_code, notified = excluded.notified,
         collected = excluded.collected,
         log_path = COALESCE(excluded.log_path, agent_tasks.log_path),
         error = excluded.error, error_code = excluded.error_code, timed_out = excluded.timed_out,
         reply = excluded.reply, notice = excluded.notice,
         cursor = excluded.cursor, output_truncated = excluded.output_truncated`,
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
      task.errorCode ?? null,
      task.timedOut ? 1 : 0,
      task.reply ?? null,
      task.notice ? JSON.stringify({ text: task.notice.text, details: task.notice.details }) : null,
      task.cursor ?? 0,
      task.outputTruncated ? 1 : 0,
    );
}

export function recordTaskProcess(
  sessionId: string,
  taskId: string,
  processId: number,
  processStart: string,
): void {
  database()
    .prepare(
      `UPDATE agent_tasks SET pid=?, process_start=?
       WHERE session_id=? AND task_id=? AND status='running'`,
    )
    .run(processId, processStart, sessionId, taskId);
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
  error_code: string | null;
  timed_out: number;
  reply: string | null;
  cursor: number;
  output_truncated: number;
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
    ...(row.error_code && { errorCode: row.error_code }),
    ...(row.timed_out === 1 && { timedOut: true }),
    ...(row.reply !== null && { reply: row.reply }),
    cursor: row.cursor,
    outputTruncated: row.output_truncated === 1,
  };
}

const storedTaskColumns = `task_id, kind, label, status, started_at, finished_at, exit_code,
  notified, collected, log_path, error, error_code, timed_out, cursor, output_truncated`;

export function readStoredTask(sessionId: string, taskId: string): StoredTask | undefined {
  const row = database()
    .prepare(`SELECT ${storedTaskColumns}, reply FROM agent_tasks WHERE session_id=? AND task_id=?`)
    .get(sessionId, taskId) as StoredTaskRecord | undefined;
  return row && storedTask(row);
}

export function listStoredTasks(sessionId: string, taskId?: string): StoredTask[] {
  const query = `SELECT ${storedTaskColumns}, NULL AS reply FROM agent_tasks WHERE session_id=?`;
  if (taskId !== undefined) {
    const row = database().prepare(`${query} AND task_id=?`).get(sessionId, taskId) as
      StoredTaskRecord | undefined;
    return row ? [storedTask(row)] : [];
  }
  return (
    database().prepare(`${query} ORDER BY started_at, task_id`).all(sessionId) as StoredTaskRecord[]
  ).map(storedTask);
}

export function updateTaskState(
  sessionId: string,
  taskId: string,
  state: {
    collected?: boolean;
    notified?: boolean;
    cursor?: number;
    outputTruncated?: boolean;
  },
): void {
  if (state.collected !== undefined)
    database()
      .prepare('UPDATE agent_tasks SET collected=? WHERE session_id=? AND task_id=?')
      .run(state.collected ? 1 : 0, sessionId, taskId);
  if (state.notified !== undefined)
    database()
      .prepare('UPDATE agent_tasks SET notified=? WHERE session_id=? AND task_id=?')
      .run(state.notified ? 1 : 0, sessionId, taskId);
  if (state.cursor !== undefined)
    database()
      .prepare('UPDATE agent_tasks SET cursor=? WHERE session_id=? AND task_id=?')
      .run(state.cursor, sessionId, taskId);
  if (state.outputTruncated !== undefined)
    database()
      .prepare('UPDATE agent_tasks SET output_truncated=? WHERE session_id=? AND task_id=?')
      .run(state.outputTruncated ? 1 : 0, sessionId, taskId);
}

export function markTaskNoticeDelivered(sessionId: string, details: TaskNoticeDetails): void {
  database()
    .prepare(
      `UPDATE agent_tasks SET notified=1, notice=NULL
       WHERE session_id=? AND task_id=? AND json_extract(notice, '$.details.noticeId')=?`,
    )
    .run(sessionId, details.taskId, details.noticeId);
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
      countDiagnostic('corrupt', 'agent_tasks');
      return [];
    }
  });
}

function lostTaskNotice(
  row: LostTaskRow,
  now: number,
  orphanStopped: boolean,
  remote: boolean,
): { text: string; details: TaskNoticeDetails; error: string } {
  const durationMs = Math.max(0, now - row.started_at);
  const error = remote
    ? 'TASK_LOST_ON_STARTUP: The application exited before this remote task finished. Its final state was not recorded and a cancellation was requested on the remote host.'
    : orphanStopped
      ? 'TASK_LOST_ON_STARTUP: The application exited before this task finished. Its process was still running at startup and was stopped during recovery; its final exit status was not recorded.'
      : 'TASK_LOST_ON_STARTUP: The application exited before this task finished, so its final state was not recorded and the task was not restarted.';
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

function stopOrphanedProcess(row: LostTaskRow): boolean {
  if (!row.pid || row.pid <= 0 || row.pid === process.pid || !row.process_start) return false;
  const current = processStartTime(row.pid);
  if (current === row.process_start) return stopProcessTree(row.pid);
  if (current !== undefined || process.platform === 'win32') return false;
  try {
    process.kill(-row.pid, 0);
    return stopProcessTree(row.pid);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH' && stopProcessTree(row.pid);
  }
}

export function recoverInterruptedTasks(now = Date.now()): number {
  const missing = database()
    .prepare(
      `SELECT session_id, task_id, kind, label, started_at, log_path, pid, process_start, remote_target
       FROM agent_tasks WHERE status='running'`,
    )
    .all() as LostTaskRow[];
  const update = database().prepare(
    `UPDATE agent_tasks
     SET status='failed', finished_at=?, error=?, error_code='TASK_LOST_ON_STARTUP', notice=?, notified=0, collected=0
     WHERE session_id=? AND task_id=? AND status='running'`,
  );
  const recover = database().transaction(() => {
    let count = 0;
    for (const row of missing) {
      const remote = parseRemoteTarget(row.remote_target);
      const notice = lostTaskNotice(row, now, !remote && stopOrphanedProcess(row), Boolean(remote));
      count += (
        update.run(
          now,
          notice.error,
          JSON.stringify({ text: notice.text, details: notice.details }),
          row.session_id,
          row.task_id,
        ) as { changes: number }
      ).changes;
      if (remote)
        database()
          .prepare('UPDATE agent_tasks SET cleanup_pending=1 WHERE session_id=? AND task_id=?')
          .run(row.session_id, row.task_id);
    }
    return count;
  });
  return recover();
}

export async function cleanupRecoveredRemoteTasks(
  sessionId?: string,
  cancel: (target: RemoteTarget, taskId: string) => Promise<void> = (target, taskId) =>
    helperSession(target).cancelTask(taskId),
): Promise<number> {
  const rows = (
    sessionId
      ? database()
          .prepare(
            `SELECT session_id, task_id, remote_target FROM agent_tasks
             WHERE cleanup_pending=1 AND session_id=?`,
          )
          .all(sessionId)
      : database()
          .prepare(
            'SELECT session_id, task_id, remote_target FROM agent_tasks WHERE cleanup_pending=1',
          )
          .all()
  ) as { session_id: string; task_id: string; remote_target: string | null }[];
  let cleaned = 0;
  for (const row of rows) {
    const key = `${row.session_id}\0${row.task_id}`;
    if (remoteCleanup.has(key)) continue;
    const target = parseRemoteTarget(row.remote_target);
    if (!target) continue;
    remoteCleanup.add(key);
    try {
      await cancel(target, row.task_id);
      database()
        .prepare('UPDATE agent_tasks SET cleanup_pending=0 WHERE session_id=? AND task_id=?')
        .run(row.session_id, row.task_id);
      cleaned += 1;
    } catch (error) {
      if (error instanceof Error && 'status' in error && error.status === 404) {
        database()
          .prepare('UPDATE agent_tasks SET cleanup_pending=0 WHERE session_id=? AND task_id=?')
          .run(row.session_id, row.task_id);
      }
    } finally {
      remoteCleanup.delete(key);
    }
  }
  return cleaned;
}

const TASK_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export function pruneTaskHistory(now = Date.now(), retentionMs = TASK_RETENTION_MS): number {
  const expired = database()
    .prepare(
      `SELECT session_id, task_id, log_path FROM agent_tasks
       WHERE status != 'running' AND finished_at IS NOT NULL AND finished_at < ?`,
    )
    .all(now - retentionMs) as {
    session_id: string;
    task_id: string;
    log_path: string | null;
  }[];
  const remove = database().prepare('DELETE FROM agent_tasks WHERE session_id=? AND task_id=?');
  return database().transaction(() => {
    let count = 0;
    for (const row of expired) {
      const changes = (remove.run(row.session_id, row.task_id) as { changes: number }).changes;
      if (!changes) continue;
      count += changes;
      if (row.log_path) {
        try {
          removeTaskOutput(row.log_path);
        } catch (error) {
          console.error(i18nT('core.failed_to_clear_expired'), error);
          countDiagnostic('write-failure', 'task_output', 1, errorCode(error));
        }
      }
    }
    return count;
  })();
}

export function deleteSessionTaskFiles(sessionId: string): void {
  const rows = database()
    .prepare('SELECT log_path FROM agent_tasks WHERE session_id=? AND log_path IS NOT NULL')
    .all(sessionId) as { log_path: string }[];
  for (const row of rows) {
    try {
      removeTaskOutput(row.log_path);
    } catch (error) {
      console.error(i18nT('core.failed_to_delete_session'), error);
      countDiagnostic('write-failure', 'task_output', 1, errorCode(error));
    }
  }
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
