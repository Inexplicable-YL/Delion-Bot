import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ConversationSection } from './agent/ConversationSection';
import { SystemNotifications } from './SystemNotifications';
import { useEditorSettings } from '../../document/view';
import { useWorkspaceStore, workspaceClient } from '../../workspace/view';
import { Button } from '../../../ui/Button';
import type { DesktopPreferences } from '../contract';
import { Switch } from '../../../ui/Switch';
import { SettingsDetails } from './SettingsDetails';
import { SettingRow } from '../../../ui/SettingRow';
import { SettingsGroup } from '../../../ui/SettingsGroup';
import { settingsClient } from './client';
import { showToast } from '../../../ui/Toast';
import { UpdateControl } from '../../update/view';
import { errorMessage } from '../../../core/protocol/contract';
import { t } from '../../../core/protocol/i18n';
import { LocaleSetting } from './LocaleSetting';
import { useSessionPreferences } from './agent/use-session-preferences';

export function GeneralSection({ navEntries }: { navEntries: ReactNode }) {
  const queryClient = useQueryClient();
  const editor = useEditorSettings();
  const directory = useWorkspaceStore((state) => state.workspace.directory);
  const session = useSessionPreferences();
  const desktop = useQuery({
    queryKey: ['settings', 'desktop'],
    queryFn: () => settingsClient.desktop(),
    enabled: Boolean(window.nisyro),
  });
  const fail = (cause: unknown) =>
    showToast({
      variant: 'error',
      title: t('settings.operation_failed'),
      description: errorMessage(cause),
    });
  const save = useMutation({
    mutationFn: (next: DesktopPreferences) => settingsClient.setDesktop(next),
    onSuccess: (next) => queryClient.setQueryData(['settings', 'desktop'], next),
    onError: fail,
  });
  const preference = (key: keyof DesktopPreferences, title: string, description: ReactNode) => (
    <SettingRow settingId={key} title={title} description={description}>
      <Switch
        label={title}
        checked={desktop.data?.[key] ?? false}
        disabled={!desktop.data || save.isPending}
        onChange={(next) => desktop.data && save.mutate({ ...desktop.data, [key]: next })}
      />
    </SettingRow>
  );

  const openAtLogin = useQuery({
    queryKey: ['settings', 'openAtLogin'],
    queryFn: () => settingsClient.openAtLogin().catch(() => false),
    enabled: Boolean(window.nisyro),
  }).data;
  const [busy, setBusy] = useState(false);

  const toggleOpenAtLogin = async (next: boolean) => {
    if (busy) return;
    setBusy(true);
    const save = async () => {
      queryClient.setQueryData(
        ['settings', 'openAtLogin'],
        window.nisyro ? await settingsClient.setOpenAtLogin(next) : next,
      );
    };
    try {
      await save();
    } catch (cause) {
      showToast({
        variant: 'error',
        title: t('settings.save_failed'),
        description: errorMessage(cause),
      });
    }
    setBusy(false);
  };

  return (
    <div className="grid gap-10">
      <h1 className="sr-only">{t('settings.universal')}</h1>
      <SettingsGroup title={t('settings.application')} settingId="desktop">
        {preference(
          'tray',
          t('settings.display_in_menu_bar'),
          t('settings.after_closing_clicking_the'),
        )}
        <SettingRow
          settingId="open-at-login"
          title={t('settings.start_automatically_at_boot')}
          description={t('settings.automatically_launch_the_application')}
        >
          <Switch
            checked={openAtLogin ?? false}
            disabled={openAtLogin === undefined || busy}
            label={t('settings.start_automatically_at_boot')}
            onChange={(next) => void toggleOpenAtLogin(next)}
          />
        </SettingRow>
        {preference(
          'keepAwake',
          t('settings.stay_awake'),
          t('settings.prevents_the_computer_from'),
        )}
        <LocaleSetting />
        <SettingRow
          settingId="working-directory"
          title={t('settings.working_data_directory')}
          description={
            <span className="wrap-anywhere">
              {t('settings.existing_files_will_not', { directory })}
            </span>
          }
        >
          <Button
            size="sm"
            variant="secondary"
            disabled={!window.nisyro}
            onClick={() =>
              void workspaceClient
                .chooseDirectory()
                .then(() => useWorkspaceStore.getState().refresh())
                .catch(fail)
            }
          >
            {t('settings.change')}
          </Button>
        </SettingRow>
        {(desktop.error || session.error) && (
          <p role="alert" className="py-2 text-ui-callout text-danger">
            {errorMessage(desktop.error ?? session.error)}
          </p>
        )}
      </SettingsGroup>
      <SettingsGroup title={t('settings.notifications')} settingId="notify">
        {preference(
          'notifications',
          t('settings.desktop_notifications'),
          <>
            {t('settings.while_the_app_is')}
            {['win32', 'darwin'].includes(window.nisyro?.platform ?? '') && (
              <Button
                size="sm"
                variant="link"
                onClick={() => void settingsClient.openNotificationSettings().catch(fail)}
              >
                {t('settings.open_system_notification_settings')}
              </Button>
            )}
          </>,
        )}
        <SettingRow
          nested
          settingId="notify-progress"
          title={t('settings.sub_agent_and_background')}
          description={t('settings.after_turning_on_the')}
        >
          <Switch
            label={t('settings.sub_agent_and_background')}
            checked={session.data?.notifyProgress ?? false}
            disabled={!session.data || session.isPending}
            onChange={(next) => session.save({ notifyProgress: next })}
          />
        </SettingRow>
        <SettingsDetails
          settingId="notification-options"
          title={t('settings.notification_options')}
        >
          <SystemNotifications />
        </SettingsDetails>
      </SettingsGroup>
      {session.data && (
        <ConversationSection
          data={session.data}
          save={session.save}
          isPending={session.isPending}
        />
      )}
      <SettingsGroup title={t('settings.file_preview_module_settings')} settingId="files">
        <SettingRow
          settingId="new-file-tabs"
          title={t('settings.open_file_in_new')}
          description={t('settings.after_closing_and_reusing')}
        >
          <Switch
            label={t('settings.open_file_in_new')}
            checked={editor.newTabs}
            onChange={editor.setNewTabs}
          />
        </SettingRow>
        <SettingRow
          settingId="word-wrap"
          title={t('settings.file_preview_automatically_wraps')}
          description={t('settings.long_lines_are_displayed')}
        >
          <Switch
            label={t('settings.file_preview_automatically_wraps')}
            checked={editor.wordWrap}
            onChange={editor.toggleWordWrap}
          />
        </SettingRow>
      </SettingsGroup>
      {navEntries}
      <UpdateControl />
    </div>
  );
}
