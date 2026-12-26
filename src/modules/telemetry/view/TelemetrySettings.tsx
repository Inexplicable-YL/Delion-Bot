import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createClient } from '../../../core/protocol/contract';
import { t } from '../../../core/protocol/i18n';
import { SettingRow } from '../../../ui/SettingRow';
import { Switch } from '../../../ui/Switch';
import { telemetryContract, type Change } from '../contract';

const client = createClient(
  telemetryContract,
  typeof window === 'undefined' ? undefined : window.nisyro?.bridge,
);
const queryKey = ['telemetry', 'status'];

export function TelemetrySettings() {
  const cache = useQueryClient();
  const status = useQuery({
    queryKey,
    queryFn: () => client.status(),
    enabled: Boolean(window.nisyro),
  });
  const change = useMutation({
    mutationFn: (input: Change) => client.change(input),
    onSuccess: (next) => {
      cache.setQueryData(queryKey, next);
    },
  });
  const state = status.data;
  const description =
    status.isError || change.isError
      ? t('telemetry.unavailable')
      : state?.blocked
        ? t('telemetry.blocked')
        : t('telemetry.description');
  return (
    <SettingRow settingId="telemetry" title={t('telemetry.title')} description={description}>
      <Switch
        label={t('telemetry.title')}
        checked={Boolean(state?.full && !state.blocked)}
        disabled={!state || state.blocked || change.isPending}
        onChange={(full) => change.mutate({ full })}
      />
    </SettingRow>
  );
}
