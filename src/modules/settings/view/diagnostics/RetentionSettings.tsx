import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { errorMessage } from '../../../../core/protocol/contract';
import type { RetentionPolicy } from '../../../../core/protocol/diagnostics';
import { t } from '../../../../core/protocol/i18n';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../../../ui/Select';
import { SettingRow } from '../../../../ui/SettingRow';
import { SettingsGroup } from '../../../../ui/SettingsGroup';
import { showToast } from '../../../../ui/Toast';
import { settingsClient } from '../client';

const policyKey = ['settings', 'diagnosticsRetention'];

const fields: {
  key: keyof RetentionPolicy;
  id: string;
  title: string;
  description: string;
  options: number[];
}[] = [
  {
    key: 'logDays',
    id: 'log-retention',
    title: 'settings.diagnostics_log_days',
    description: 'settings.diagnostics_log_days_description',
    options: [3, 7, 14, 30],
  },
  {
    key: 'logMegabytes',
    id: 'log-size',
    title: 'settings.diagnostics_log_size',
    description: 'settings.diagnostics_log_size_description',
    options: [16, 64, 128, 256],
  },
  {
    key: 'recordDays',
    id: 'record-retention',
    title: 'settings.diagnostics_record_days',
    description: 'settings.diagnostics_record_days_description',
    options: [7, 30, 60, 90],
  },
  {
    key: 'taskDays',
    id: 'task-retention',
    title: 'settings.diagnostics_task_days',
    description: 'settings.diagnostics_task_days_description',
    options: [7, 30, 90, 180],
  },
  {
    key: 'artifactDays',
    id: 'artifact-retention',
    title: 'settings.diagnostics_artifact_days',
    description: 'settings.diagnostics_artifact_days_description',
    options: [7, 30, 60, 90],
  },
];

const optionLabel = (key: keyof RetentionPolicy, value: number) =>
  key === 'logMegabytes' ? `${value} MB` : t('settings.diagnostics_days', { count: value });

export function RetentionSettings() {
  const client = useQueryClient();
  const policy = useQuery({
    queryKey: policyKey,
    queryFn: () => settingsClient.diagnosticsRetention(),
    enabled: Boolean(window.nisyro),
  });
  const save = useMutation({
    mutationFn: (patch: Partial<RetentionPolicy>) => settingsClient.setDiagnosticsRetention(patch),
    onSuccess: (next) => {
      client.setQueryData(policyKey, next);
      return client.invalidateQueries({ queryKey: ['settings', 'diagnosticsHealth'] });
    },
    onError: (cause) =>
      showToast({
        variant: 'error',
        title: t('settings.save_failed'),
        description: errorMessage(cause),
      }),
  });
  return (
    <SettingsGroup title={t('settings.diagnostics_retention')}>
      {fields.map(({ key, id, title, description, options }) => {
        const value = policy.data?.[key];
        const choices =
          value === undefined || options.includes(value)
            ? options
            : [...options, value].sort((left, right) => left - right);
        return (
          <SettingRow key={key} settingId={id} title={t(title)} description={t(description)}>
            <Select
              value={value === undefined ? '' : String(value)}
              disabled={value === undefined || save.isPending}
              onValueChange={(next) => save.mutate({ [key]: Number(next) })}
            >
              <SelectTrigger aria-label={t(title)} className="w-32">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {choices.map((option) => (
                  <SelectItem key={option} value={String(option)}>
                    {optionLabel(key, option)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingRow>
        );
      })}
    </SettingsGroup>
  );
}
