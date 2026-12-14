import { randomUUID } from 'node:crypto';
import { hostPorts } from '../../../core/ports';
import {
  markNotificationRead,
  publishNotificationState,
  registerNoticeSource,
  systemNotifyItem,
  upsertNotification,
} from '../../notifications';

const SOURCE = 'chat';
const ACCOUNT = 'local';

export function pruneSessionNotices(): void {
  hostPorts()
    .database()
    .prepare(
      `DELETE FROM notifications WHERE source = ? AND NOT EXISTS (
         SELECT 1 FROM sessions WHERE sessions.id = json_extract(notifications.href, '$.sessionId'))`,
    )
    .run(SOURCE);
}

export function registerSessionNotices(): void {
  registerNoticeSource({
    id: SOURCE,
    account: () => ACCOUNT,
    refresh: async () => pruneSessionNotices(),
    link: ({ sessionId }) => {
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
  title: string,
  body: string,
  id = `${SOURCE}:${randomUUID()}`,
): string {
  const href = { sessionId };
  upsertNotification(SOURCE, ACCOUNT, id, title, body, new Date().toISOString(), href);
  systemNotifyItem({ id, source: SOURCE, title, href }, body);
  publishNotificationState();
  return id;
}

export function readSessionNotices(sessionId: string): void {
  const db = hostPorts().database();
  const unread = `source = ? AND read_at IS NULL AND json_extract(href, '$.sessionId') = ?`;
  if (!db.prepare(`SELECT 1 FROM notifications WHERE ${unread}`).get(SOURCE, sessionId)) return;
  db.prepare(`UPDATE notifications SET read_at = ? WHERE ${unread}`).run(
    new Date().toISOString(),
    SOURCE,
    sessionId,
  );
  publishNotificationState();
}

export function settleSessionNotice(id: string): void {
  void markNotificationRead(id).catch((error: unknown) =>
    console.error('标记对话通知已读失败', error),
  );
}
