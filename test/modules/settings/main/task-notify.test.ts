import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';

let database: DatabaseSync;

vi.mock('../../../../src/modules/chat', () => ({
  notifySession: vi.fn(),
  notifyScheduleTask: vi.fn(),
}));

import { provideTestHostPorts } from '../../../core/host-mock';
import { notifyScheduleTask, notifySession } from '../../../../src/modules/chat';
import {
  notifyRunFinished,
  notifyScheduleFailed,
} from '../../../../src/modules/settings/main/task-notify';
import { setTaskNotificationPrefs } from '../../../../src/modules/settings/main/prefs';

function insert(sql: string, ...values: SQLInputValue[]) {
  database.prepare(sql).run(...values);
}

provideTestHostPorts({ database: () => database as never });

beforeEach(() => {
  database = new DatabaseSync(':memory:');
  database.exec(`
    CREATE TABLE workspace_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT);
  `);
  insert("INSERT INTO sessions VALUES ('session-1', '整理复习计划')");
  vi.mocked(notifySession).mockClear();
  vi.mocked(notifyScheduleTask).mockClear();
});

describe('notifyRunFinished', () => {
  it('notifies on failure by default and includes the session title', () => {
    notifyRunFinished('session-1', 'failed');
    expect(notifySession).toHaveBeenCalledWith(
      'session-1',
      'settings.task_failed',
      '整理复习计划',
      'run',
    );
  });

  it('respects an explicit opt-out from completion notices', () => {
    setTaskNotificationPrefs({ completed: false, failed: true });
    notifyRunFinished('session-1', 'completed');
    expect(notifySession).not.toHaveBeenCalled();
  });

  it('notifies on completion by default', () => {
    notifyRunFinished('session-1', 'completed');
    expect(notifySession).toHaveBeenCalledWith(
      'session-1',
      'settings.mission_accomplished',
      '整理复习计划',
      'run',
    );
  });
});

describe('notifyScheduleFailed', () => {
  it('records the failed delivery with the task title and error', () => {
    notifyScheduleFailed('task-1', '每日简报', '会话已归档');
    expect(notifyScheduleTask).toHaveBeenCalledWith(
      'task-1',
      'settings.automated_task_delivery_failed',
      '每日简报 · 会话已归档',
    );
  });

  it('respects an opt-out from failure notices', () => {
    setTaskNotificationPrefs({ completed: true, failed: false });
    notifyScheduleFailed('task-1', '每日简报', '会话已归档');
    expect(notifyScheduleTask).not.toHaveBeenCalled();
  });
});
