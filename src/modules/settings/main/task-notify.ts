import { hostPorts, type Notifier } from '../../../core/ports';
import { t } from '../../../core/protocol/i18n';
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
    const titleKey =
      status === 'completed' ? 'settings.mission_accomplished' : 'settings.task_failed';
    const body = detail ?? row?.title ?? t('settings.nisyro_session');
    if (!source) return void notifySession(sessionId, titleKey, body, 'run');
    const titleKeys = {
      schedule:
        status === 'completed'
          ? 'settings.automated_task_completed'
          : 'settings.automation_task_failed',
      goal: 'settings.goal_achieved',
      background: 'settings.all_background_tasks_are',
    };
    notifySession(sessionId, titleKeys[source], body, source);
  } catch (error) {
    console.error(t('settings.task_end_notification_failed'), error);
  }
};

export const notifyScheduleFailed: Notifier['notifyScheduleFailed'] = (taskId, title, error) => {
  try {
    if (!getTaskNotificationPrefs().failed) return;
    notifyScheduleTask(taskId, 'settings.automated_task_delivery_failed', `${title} · ${error}`);
  } catch (cause) {
    console.error(t('settings.automation_task_failure_notification'), cause);
  }
};
