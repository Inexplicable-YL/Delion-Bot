import { t as i18nT } from '../../../core/protocol/i18n';
import { randomUUID } from 'node:crypto';
import { hostPorts } from '../../../core/ports';
import {
  markNotificationRead,
  publishNotificationState,
  registerNoticeSource,
  systemNotifyItem,
  upsertNotification,
} from '../../notifications';

const sources = ['chat', 'run', 'goal', 'background', 'schedule'] as const;
const sessionRows = `source IN (${sources.map((source) => `'${source}'`).join(',')}) AND json_extract(href, '$.sessionId') IS NOT NULL`;
const ACCOUNT = 'local';

export function pruneSessionNotices(): void {
  hostPorts()
    .database()
    .prepare(
      `DELETE FROM notifications WHERE ${sessionRows} AND NOT EXISTS (
         SELECT 1 FROM sessions WHERE sessions.id = json_extract(notifications.href, '$.sessionId'))`,
    )
    .run();
}

export function registerSessionNotices(): void {
  for (const source of sources)
    registerNoticeSource({
      id: source,
      account: () => ACCOUNT,
      refresh: async () => {
        if (source === 'chat') pruneSessionNotices();
      },
      link: ({ sessionId, taskId }) => {
        if (source === 'schedule' && typeof taskId === 'string')
          return { target: { page: 'schedule', taskId } };
        if (typeof sessionId !== 'string') return null;
        const session = hostPorts()
          .database()
          .prepare('SELECT project_id FROM sessions WHERE id = ?')
          .get(sessionId) as { project_id: string | null } | undefined;
        return session
          ? { target: { page: 'chat', projectId: session.project_id, sessionId } }
          : null;
      },
    });
}

export function notifySession(
  sessionId: string,
  titleKey: string,
  body: string,
  source: (typeof sources)[number] = 'chat',
): string {
  const id = `${source}:${randomUUID()}`;
  const href = { sessionId };
  upsertNotification(source, ACCOUNT, id, titleKey, body, new Date().toISOString(), href);
  systemNotifyItem({ id, source, titleKey, href }, body);
  publishNotificationState();
  return id;
}

export function readSessionNotices(sessionId: string): void {
  const db = hostPorts().database();
  const unread = `${sessionRows} AND read_at IS NULL AND json_extract(href, '$.sessionId') = ?`;
  if (!db.prepare(`SELECT 1 FROM notifications WHERE ${unread}`).get(sessionId)) return;
  db.prepare(`UPDATE notifications SET read_at = ? WHERE ${unread}`).run(
    new Date().toISOString(),
    sessionId,
  );
  publishNotificationState();
}

export function settleSessionNotice(id: string): void {
  void markNotificationRead(id).catch((error: unknown) =>
    console.error(i18nT('chat.marking_conversation_notification_as'), error),
  );
}

export function notifyScheduleTask(taskId: string, titleKey: string, body: string): void {
  const id = `schedule:${randomUUID()}`;
  const href = { taskId };
  upsertNotification('schedule', ACCOUNT, id, titleKey, body, new Date().toISOString(), href);
  systemNotifyItem({ id, source: 'schedule', titleKey, href }, body);
  publishNotificationState();
}

export function removeScheduleNotices(taskIds: readonly string[]): void {
  if (!taskIds.length) return;
  const remove = hostPorts()
    .database()
    .prepare(
      `DELETE FROM notifications WHERE source = 'schedule' AND json_extract(href, '$.taskId') = ?`,
    );
  for (const taskId of taskIds) remove.run(taskId);
  publishNotificationState();
}
