import { hostPorts, type Notifier } from '../../../core/ports';
import { notifyScheduleTask, notifySession } from '../../chat';
import { getTaskNotificationPrefs } from './prefs';

export const notifyRunFinished: Notifier['notifyRunFinished'] = (
  sessionId,
  status,
  source,
  detail,
) => {
  try {
    const prefs = getTaskNotificationPrefs();
    if (status === 'completed' && !prefs.completed) return;
    if (status === 'failed' && !prefs.failed) return;
    const row = hostPorts()
      .database()
      .prepare('SELECT title FROM sessions WHERE id=?')
      .get(sessionId) as { title: string } | undefined;
    const title = status === 'completed' ? '任务完成' : '任务失败';
    const body = detail ?? row?.title ?? 'Delion Bot 会话';
    if (!source) return void notifySession(sessionId, title, body, 'run');
    const titles = { schedule: `自动化${title}`, goal: '目标达成', background: '后台任务全部结束' };
    notifySession(sessionId, titles[source], body, source);
  } catch (error) {
    console.error('任务结束通知失败', error);
  }
};

export const notifyScheduleFailed: Notifier['notifyScheduleFailed'] = (taskId, title, error) => {
  try {
    if (!getTaskNotificationPrefs().failed) return;
    notifyScheduleTask(taskId, '自动化任务投递失败', `${title} · ${error}`);
  } catch (cause) {
    console.error('自动化任务失败通知失败', cause);
  }
};
