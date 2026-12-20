import Database from 'better-sqlite3';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { provideTestHostPorts } from '../../../core/host-mock';
import { t } from '../../../../src/core/protocol/i18n';
import { hostPorts } from '../../../../src/core/ports';
import {
  notifySession,
  readSessionNotices,
  registerSessionNotices,
} from '../../../../src/modules/chat/main/session-notices';
import { notificationsSchema } from '../../../../src/modules/notifications/data/schema';
import {
  notificationState,
  refreshNotifications,
} from '../../../../src/modules/notifications/main/store';

let db: Database.Database;

registerSessionNotices();

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(`
    CREATE TABLE sessions (id TEXT PRIMARY KEY, project_id TEXT);
    CREATE TABLE workspace_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  for (const table of notificationsSchema.tables) db.exec(table);
  db.prepare("INSERT INTO sessions VALUES ('session-1', 'project-1')").run();
  provideTestHostPorts({ database: () => db });
});

describe('对话通知', () => {
  it('进入通知中心并指向所属对话，桌面通知点开后跳到同一条', async () => {
    await refreshNotifications();
    const id = notifySession('session-1', 'settings.task_failed', '整理复习计划');
    expect(notificationState()).toMatchObject({
      unreadCount: 1,
      items: [
        {
          id,
          source: 'chat',
          titleKey: 'settings.task_failed',
          body: '整理复习计划',
          target: { page: 'chat', projectId: 'project-1', sessionId: 'session-1' },
        },
      ],
    });
    const [title, body, open] = vi.mocked(hostPorts().notifier.show).mock.calls.at(-1)!;
    expect([title, body]).toEqual([t('settings.task_failed'), '整理复习计划']);
    open?.();
    expect(hostPorts().broadcaster.send).toHaveBeenCalledWith('notifications:open', {
      id,
      target: { page: 'chat', projectId: 'project-1', sessionId: 'session-1' },
    });
  });

  it('对话删除后刷新时清掉它的通知，不再计入未读', async () => {
    notifySession('session-1', 'chat.need_your_answer', '整理复习计划');
    db.prepare("DELETE FROM sessions WHERE id = 'session-1'").run();
    await refreshNotifications();
    expect(notificationState()).toMatchObject({ totalCount: 0, unreadCount: 0, items: [] });
  });

  it('打开对话时只把这个对话的通知标为已读', () => {
    db.prepare("INSERT INTO sessions VALUES ('session-2', NULL)").run();
    notifySession('session-1', 'chat.need_your_answer', '整理复习计划');
    notifySession('session-2', 'settings.task_failed', '写周报');
    readSessionNotices('session-1');
    const { unreadCount, items } = notificationState();
    expect(unreadCount).toBe(1);
    expect(items.filter((item) => !item.readAt).map((item) => item.titleKey)).toEqual([
      'settings.task_failed',
    ]);
  });
});
