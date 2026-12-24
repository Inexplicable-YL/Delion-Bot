import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { errorMessage } from '../../../../core/protocol/contract';
import type {
  CrashKind,
  DiagnosticsHealth,
  HealthLevel,
} from '../../../../core/protocol/diagnostics';
import { getLocale, t } from '../../../../core/protocol/i18n';
import { ErrorText } from '../../../../ui/Alert';
import { Button } from '../../../../ui/Button';
import { formatBytes } from '../../../../ui/format-bytes';
import { SettingRow } from '../../../../ui/SettingRow';
import { SettingsGroup } from '../../../../ui/SettingsGroup';
import { StatusPill } from '../../../../ui/StatusPill';
import { showToast } from '../../../../ui/Toast';
import { settingsClient } from '../client';

const healthKey = ['settings', 'diagnosticsHealth'];
const tones = { ok: 'green', warning: 'orange', error: 'red' } as const;
const size = (bytes: number) => formatBytes(bytes) ?? '0 B';

const crashLabels: Record<CrashKind, string> = {
  'uncaught-exception': 'settings.diagnostics_crash_main',
  'unhandled-rejection': 'settings.diagnostics_crash_main',
  'renderer-error': 'settings.diagnostics_crash_interface',
  'render-process-gone': 'settings.diagnostics_crash_interface_gone',
  'child-process-gone': 'settings.diagnostics_crash_child',
  'startup-failure': 'settings.diagnostics_crash_startup',
  'unclean-exit': 'settings.diagnostics_crash_unclean',
};

const levelText = (status: HealthLevel) =>
  status === 'ok'
    ? t('settings.diagnostics_ok')
    : status === 'warning'
      ? t('settings.diagnostics_warning')
      : t('settings.diagnostics_error');

function HealthRow({
  id,
  title,
  status,
  details,
}: {
  id: string;
  title: string;
  status: HealthLevel;
  details: (string | false)[];
}) {
  return (
    <SettingRow
      settingId={id}
      title={title}
      description={details.filter((detail) => detail !== false).join(' · ')}
    >
      <StatusPill size="sm" tone={tones[status]}>
        {levelText(status)}
      </StatusPill>
    </SettingRow>
  );
}

function HealthDetails({ health }: { health: DiagnosticsHealth }) {
  const { database, migrations, writes, log, crashes, sessions, storage } = health;
  const failed = health.counters.filter(
    ({ kind }) => kind === 'write-failure' || kind === 'dropped',
  );
  return (
    <>
      <HealthRow
        id="database-health"
        title={t('settings.diagnostics_database')}
        status={database.status}
        details={[
          size(database.bytes + database.walBytes),
          database.checked
            ? database.problems.length
              ? t('settings.diagnostics_database_problems', { count: database.problems.length })
              : t('settings.diagnostics_database_intact')
            : t('settings.diagnostics_database_unchecked'),
        ]}
      />
      <HealthRow
        id="migration-health"
        title={t('settings.diagnostics_migrations')}
        status={migrations.status}
        details={[
          t('settings.diagnostics_migrations_applied', {
            applied: migrations.applied,
            expected: migrations.expected,
          }),
          migrations.missing.length > 0 && migrations.missing.join(', '),
        ]}
      />
      <HealthRow
        id="write-health"
        title={t('settings.diagnostics_writes')}
        status={writes.status}
        details={[
          t('settings.diagnostics_write_counts', {
            failures: writes.failures,
            dropped: writes.dropped,
          }),
          t('settings.diagnostics_record_counts', {
            corrupt: writes.corrupt,
            truncated: writes.truncated,
          }),
          writes.pending > 0 && t('settings.diagnostics_pending', { count: writes.pending }),
          failed.length > 0 &&
            failed
              .slice(0, 3)
              .map(({ area, count, lastCode }) =>
                lastCode ? `${area} ${count} (${lastCode})` : `${area} ${count}`,
              )
              .join(', '),
        ]}
      />
      <HealthRow
        id="log-health"
        title={t('settings.diagnostics_log')}
        status={log.status}
        details={[
          log.enabled
            ? t('settings.diagnostics_log_usage', {
                files: log.files,
                size: size(log.bytes),
                limit: size(log.limitBytes),
              })
            : t('settings.diagnostics_log_disabled'),
        ]}
      />
      <HealthRow
        id="crash-health"
        title={t('settings.diagnostics_crashes')}
        status={crashes.status}
        details={[
          t('settings.diagnostics_crash_count', { count: crashes.total }),
          crashes.uncleanExit && t('settings.diagnostics_unclean_exit'),
          crashes.recent[0] !== undefined &&
            t('settings.diagnostics_last_crash', {
              time: new Date(crashes.recent[0].at).toLocaleString(getLocale()),
              kind: t(crashLabels[crashes.recent[0].kind]),
            }),
        ]}
      />
      <HealthRow
        id="session-health"
        title={t('settings.diagnostics_sessions')}
        status={sessions.status}
        details={[
          t('settings.diagnostics_sessions_checked', {
            checked: sessions.checked,
            total: sessions.total,
          }),
          sessions.repaired > 0 &&
            t('settings.diagnostics_sessions_repaired', { count: sessions.repaired }),
          sessions.damaged + sessions.unreadable + sessions.missing > 0 &&
            t('settings.diagnostics_sessions_damaged', {
              count: sessions.damaged + sessions.unreadable + sessions.missing,
            }),
          sessions.skipped > 0 &&
            t('settings.diagnostics_sessions_skipped', { count: sessions.skipped }),
        ]}
      />
      <HealthRow
        id="disk-health"
        title={t('settings.diagnostics_storage')}
        status={storage.status}
        details={[
          t('settings.diagnostics_storage_used', {
            size: size(storage.areas.reduce((sum, { bytes }) => sum + bytes, 0)),
          }),
          storage.freeBytes !== null &&
            t('settings.diagnostics_storage_free', { size: size(storage.freeBytes) }),
          health.lastSweep !== null &&
            t('settings.diagnostics_last_sweep', {
              time: new Date(health.lastSweep.at).toLocaleString(getLocale()),
              count: health.lastSweep.areas.reduce((sum, { removed }) => sum + removed, 0),
            }),
        ]}
      />
    </>
  );
}

export function HealthReport() {
  const client = useQueryClient();
  const report = useQuery({
    queryKey: healthKey,
    queryFn: () => settingsClient.diagnosticsHealth({}),
    enabled: Boolean(window.nisyro),
    retry: false,
  });
  const onError = (cause: unknown) =>
    showToast({
      variant: 'error',
      title: t('settings.operation_failed'),
      description: errorMessage(cause),
    });
  const check = useMutation({
    mutationFn: () => settingsClient.diagnosticsHealth({ deep: true }),
    onSuccess: (result) => client.setQueryData(healthKey, result),
    onError,
  });
  const reset = useMutation({
    mutationFn: () => settingsClient.resetDiagnosticCounters(),
    onSuccess: () => void report.refetch(),
    onError,
  });
  const health = report.data;
  const hasCounters = Boolean(health?.counters.length);
  return (
    <SettingsGroup title={t('settings.diagnostics_self_check')}>
      <SettingRow
        settingId="self-check"
        title={
          health
            ? health.status === 'ok'
              ? t('settings.diagnostics_healthy')
              : t('settings.diagnostics_attention')
            : t('settings.diagnostics_checking')
        }
        description={t('settings.diagnostics_self_check_description')}
      >
        <div className="flex items-center gap-2">
          {hasCounters && (
            <Button
              size="sm"
              variant="ghost"
              disabled={reset.isPending}
              onClick={() => reset.mutate()}
            >
              {t('settings.diagnostics_reset_counters')}
            </Button>
          )}
          <Button
            size="sm"
            variant="secondary"
            disabled={check.isPending || report.isFetching}
            onClick={() => check.mutate()}
          >
            {check.isPending
              ? t('settings.diagnostics_checking')
              : t('settings.diagnostics_check_all')}
          </Button>
        </div>
      </SettingRow>
      {health && <HealthDetails health={health} />}
      {report.error && <ErrorText>{errorMessage(report.error)}</ErrorText>}
    </SettingsGroup>
  );
}
