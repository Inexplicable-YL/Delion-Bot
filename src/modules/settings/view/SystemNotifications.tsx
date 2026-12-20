import { getLocale, t as i18nT } from '../../../core/protocol/i18n';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BellSlashIcon as BellOff } from '@heroicons/react/24/outline';
import type { TaskNotificationPrefs } from '../contract';
import { notificationsClient, useNotificationState } from '../../notifications/view';
import { Button } from '../../../ui/Button';
import { Switch } from '../../../ui/Switch';
import { SettingRow } from '../../../ui/SettingRow';
import { settingsClient } from './client';
import { showToast } from '../../../ui/Toast';
import { ErrorText } from '../../../ui/Alert';
import { errorMessage } from '../../../core/protocol/contract';

function snoozeUntil(kind: '30m' | '1h' | 'tomorrow'): string {
  const until = new Date();
  if (kind === '30m') until.setMinutes(until.getMinutes() + 30);
  else if (kind === '1h') until.setHours(until.getHours() + 1);
  else {
    until.setDate(until.getDate() + 1);
    until.setHours(9, 0, 0, 0);
  }
  return until.toISOString();
}

export function SystemNotifications() {
  const queryClient = useQueryClient();
  const taskQuery = useQuery({
    queryKey: ['settings', 'taskNotifications'],
    queryFn: () => settingsClient.taskNotifications(),
    enabled: Boolean(window.nisyro),
  });
  const task = taskQuery.data;
  const loadError = taskQuery.error;
  const snoozedUntil = useNotificationState().data?.snoozedUntil ?? null;
  const [busy, setBusy] = useState(false);

  const toggleTask = async (key: 'completed' | 'failed', next: boolean) => {
    if (busy || task === undefined) return;
    setBusy(true);
    const previous = task;
    queryClient.setQueryData(['settings', 'taskNotifications'], { ...task, [key]: next });
    const save = async () => {
      const saved = window.nisyro
        ? await settingsClient.setTaskNotifications({ ...task, [key]: next })
        : ({ ...task, [key]: next } satisfies TaskNotificationPrefs);
      queryClient.setQueryData(['settings', 'taskNotifications'], saved);
    };
    try {
      await save();
    } catch (cause) {
      queryClient.setQueryData(['settings', 'taskNotifications'], previous);
      showToast({
        variant: 'error',
        title: i18nT('settings.save_failed'),
        description: errorMessage(cause),
      });
    }
    setBusy(false);
  };

  const changeSnooze = async (until: string | null) => {
    if (!window.nisyro) return;
    setBusy(true);
    const failureTitle =
      until === null
        ? i18nT('settings.recovery_notification_failed')
        : i18nT('settings.failed_to_pause_notifications');
    try {
      await notificationsClient.setSnooze(until);
    } catch (cause) {
      showToast({
        variant: 'error',
        title: failureTitle,
        description: errorMessage(cause),
      });
    }
    setBusy(false);
  };

  return (
    <>
      <SettingRow
        nested
        settingId="notify-run-failed"
        title={i18nT('settings.reminder_when_task_fails')}
        description={i18nT('settings.including_automated_task_delivery')}
      >
        <Switch
          checked={task?.failed ?? true}
          disabled={task === undefined || busy}
          label={i18nT('settings.reminder_when_task_fails')}
          onChange={(next) => void toggleTask('failed', next)}
        />
      </SettingRow>
      <SettingRow
        nested
        settingId="notify-run-completed"
        title={i18nT('settings.reminder_when_task_is')}
        description={i18nT('settings.including_goal_achievement_completion')}
      >
        <Switch
          checked={task?.completed ?? true}
          disabled={task === undefined || busy}
          label={i18nT('settings.reminder_when_task_is')}
          onChange={(next) => void toggleTask('completed', next)}
        />
      </SettingRow>
      <SettingRow
        nested
        description={
          snoozedUntil ? (
            <span role="status">
              {i18nT('settings.has_been_suspended_to')}{' '}
              {new Date(snoozedUntil).toLocaleString(getLocale())}
            </span>
          ) : undefined
        }
        settingId="snooze"
        title={i18nT('settings.pause_notifications')}
      >
        <div className="flex flex-wrap items-center gap-2">
          {window.nisyro ? (
            <>
              <Button
                disabled={busy}
                onClick={() => void changeSnooze(snoozeUntil('30m'))}
                size="sm"
                variant="secondary"
              >
                {i18nT('settings.30_minutes')}
              </Button>
              <Button
                disabled={busy}
                onClick={() => void changeSnooze(snoozeUntil('1h'))}
                size="sm"
                variant="secondary"
              >
                {i18nT('settings.1_hour')}
              </Button>
              <Button
                disabled={busy}
                onClick={() => void changeSnooze(snoozeUntil('tomorrow'))}
                size="sm"
                variant="secondary"
              >
                {i18nT('settings.tomorrow_morning_9am')}
              </Button>
              {snoozedUntil ? (
                <Button
                  disabled={busy}
                  onClick={() => void changeSnooze(null)}
                  size="sm"
                  variant="ghost"
                >
                  <BellOff />
                  {i18nT('settings.resume_notification')}
                </Button>
              ) : null}
            </>
          ) : (
            <span className="text-ui-subhead text-ink-2">
              {i18nT('settings.the_paused_state_is')}
            </span>
          )}
        </div>
      </SettingRow>

      {loadError && <ErrorText>{errorMessage(loadError)}</ErrorText>}
    </>
  );
}
