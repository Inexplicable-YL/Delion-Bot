import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Switch } from '../../../ui/Switch';
import { TrashIcon as Trash2 } from '@heroicons/react/24/outline';
import { Button } from '../../../ui/Button';
import { formatBytes } from '../../../ui/format-bytes';
import { SettingRow } from '../../../ui/SettingRow';
import { SettingsGroup } from '../../../ui/SettingsGroup';
import { settingsClient } from './client';
import { showToast } from '../../../ui/Toast';
import { errorMessage } from '../../../core/protocol/contract';
import { getLocale, t } from '../../../core/protocol/i18n';

export function CacheUsage() {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  const size = useQuery({
    queryKey: ['settings', 'storageUsage'],
    queryFn: () => settingsClient.storageUsage(),
    enabled: Boolean(window.nisyro),
    retry: false,
  });
  const client = useQueryClient();
  const autoClean = useQuery({
    queryKey: ['settings', 'autoClean'],
    queryFn: () => settingsClient.autoClean(),
    enabled: Boolean(window.nisyro),
  });
  const onError = (cause: unknown) =>
    showToast({
      variant: 'error',
      title: t('settings.operation_failed'),
      description: errorMessage(cause),
    });
  const save = useMutation({
    mutationFn: (enabled: boolean) => settingsClient.setAutoClean(enabled),
    onSuccess: (enabled) => client.setQueryData(['settings', 'autoClean'], enabled),
    onError,
  });
  const backup = useMutation({
    mutationFn: () => settingsClient.exportData(),
    onSuccess: (result) => {
      if (result.status === 'failed')
        showToast({
          variant: 'error',
          title: t('settings.backup_failed'),
          description: result.reason,
        });
      if (result.status === 'exported')
        showToast({
          variant: 'success',
          title: result.skipped.length
            ? t('settings.the_backup_has_been')
            : t('settings.backup_exported'),
          description: result.path,
        });
    },
    onError,
  });
  const usage = size.data;
  const bytes = usage?.cache ?? null;
  const total = usage ? usage.sessions + usage.cache + usage.other : 0;
  const format = (value: number) => formatBytes(value) ?? '0 B';

  const clear = async () => {
    if (!window.nisyro || busy) return;
    setBusy(true);
    const clearAndReport = async () => {
      const result = await settingsClient.clearCache();
      setConfirming(false);
      void size.refetch();
      const freed = formatBytes(result.freed);
      showToast({
        variant: 'success',
        title: freed ? t('settings.cleared', { size: freed }) : t('settings.no_cache_to_clear'),
        description: result.blocked ? t('settings.some_files_are_being') : undefined,
      });
    };
    try {
      await clearAndReport();
    } catch (cause) {
      showToast({
        variant: 'error',
        title: t('settings.clear_cache_failed'),
        description: errorMessage(cause),
      });
    }
    setBusy(false);
  };

  return (
    <>
      <SettingsGroup title={t('settings.this_device')}>
        <div>
          <SettingRow
            settingId="storage-usage"
            title={
              usage
                ? t('settings.nisyro_occupies', { size: format(total) })
                : size.isError
                  ? t('settings.unable_to_count_storage')
                  : t('settings.counting')
            }
            description={t('settings.only_the_application_data')}
          >
            <div className="flex items-center gap-2">
              {usage && (
                <span className="text-ui-subhead text-ink-2">
                  {t('settings.calculated_at')}{' '}
                  {new Date(size.dataUpdatedAt).toLocaleTimeString(getLocale(), {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              )}
              <Button
                size="sm"
                variant="secondary"
                disabled={size.isFetching}
                onClick={() => void size.refetch()}
              >
                {size.isFetching ? t('settings.statistical') : t('settings.recount')}
              </Button>
            </div>
          </SettingRow>
        </div>
        {usage && (
          <div className="pb-3">
            <div className="flex h-2.5 overflow-hidden rounded-full bg-fill" aria-hidden="true">
              <span className="bg-accent" style={{ flexGrow: usage.sessions }} />
              <span className="bg-warning" style={{ flexGrow: usage.cache }} />
              <span className="bg-ink-3" style={{ flexGrow: usage.other }} />
            </div>
          </div>
        )}
        {size.error && (
          <p className="py-2 text-ui-callout text-danger">{errorMessage(size.error)}</p>
        )}
      </SettingsGroup>
      <SettingsGroup title={t('settings.storage_details')}>
        {usage && (
          <SettingRow
            settingId="session-storage"
            title={t('settings.conversation_record')}
            description={t('settings.primary_sessions_including_archived', { count: usage.count })}
            leading={<span className="size-2 shrink-0 rounded-full bg-accent" />}
          >
            {format(usage.sessions)}
          </SettingRow>
        )}
        <SettingRow
          leading={<span className="size-2 shrink-0 rounded-full bg-warning" />}
          description={t('settings.including_network_cache_code')}
          settingId="cache-usage"
          title={
            <span className="flex items-baseline gap-2">
              {t('settings.cache_occupied')}{' '}
              <span className="text-ui-subhead tabular-nums text-ink-2">
                {bytes === null ? '—' : format(bytes)}
              </span>
            </span>
          }
        >
          {confirming ? (
            <div className="flex items-center gap-2">
              <Button disabled={busy} onClick={() => void clear()} size="sm" variant="destructive">
                {busy ? t('settings.clearing') : t('settings.confirm_clear')}
              </Button>
              <Button
                disabled={busy}
                onClick={() => setConfirming(false)}
                size="sm"
                variant="ghost"
              >
                {t('settings.cancel')}
              </Button>
            </div>
          ) : (
            <Button
              disabled={busy || !bytes || !window.nisyro}
              onClick={() => setConfirming(true)}
              size="sm"
              variant="secondary"
            >
              <Trash2 />
              {t('settings.clear_cache')}
            </Button>
          )}
        </SettingRow>
        <SettingRow
          nested
          settingId="auto-clean"
          title={t('settings.clear_network_cache_on')}
          description={t('settings.only_the_main_window')}
        >
          <Switch
            label={t('settings.clear_network_cache_on')}
            checked={autoClean.data ?? false}
            disabled={autoClean.data === undefined || save.isPending}
            onChange={(next) => save.mutate(next)}
          />
        </SettingRow>
        {usage && (
          <SettingRow
            settingId="other-storage"
            title={t('settings.other_application_data')}
            description={t('settings.databases_settings_add_ons')}
            leading={<span className="size-2 shrink-0 rounded-full bg-ink-3" />}
          >
            {format(usage.other)}
          </SettingRow>
        )}
      </SettingsGroup>
      <SettingsGroup title={t('settings.data_and_backup')}>
        {usage && (
          <SettingRow
            settingId="data-directory"
            title={t('settings.application_data_directory')}
            description={<span className="wrap-anywhere">{usage.directory}</span>}
          >
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void settingsClient.openDataDirectory().catch(onError)}
            >
              {t('settings.open_directory')}
            </Button>
          </SettingRow>
        )}
        <SettingRow
          settingId="backup"
          title={t('settings.local_backup')}
          description={t('settings.export_application_data_working')}
        >
          <Button
            size="sm"
            variant="secondary"
            disabled={backup.isPending}
            onClick={() => backup.mutate()}
          >
            {backup.isPending ? t('settings.exporting') : t('settings.export_backup')}
          </Button>
        </SettingRow>
      </SettingsGroup>
    </>
  );
}
