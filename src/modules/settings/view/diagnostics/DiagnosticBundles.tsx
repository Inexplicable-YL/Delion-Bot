import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { errorMessage } from '../../../../core/protocol/contract';
import {
  bundleLevels,
  type BundleLevel,
  type DiagnosticBundle,
} from '../../../../core/protocol/diagnostics';
import { getLocale, t } from '../../../../core/protocol/i18n';
import { Button } from '../../../../ui/Button';
import { formatBytes } from '../../../../ui/format-bytes';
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

const bundlesKey = ['settings', 'diagnosticBundles'];

const levels: Record<BundleLevel, { label: string; description: string }> = {
  minimal: {
    label: 'settings.diagnostics_level_minimal',
    description: 'settings.diagnostics_level_minimal_description',
  },
  standard: {
    label: 'settings.diagnostics_level_standard',
    description: 'settings.diagnostics_level_standard_description',
  },
  extended: {
    label: 'settings.diagnostics_level_extended',
    description: 'settings.diagnostics_level_extended_description',
  },
};

const onError = (cause: unknown) =>
  showToast({
    variant: 'error',
    title: t('settings.operation_failed'),
    description: errorMessage(cause),
  });

function BundleRow({ bundle, onDelete }: { bundle: DiagnosticBundle; onDelete: () => void }) {
  const save = async () => {
    const path = await settingsClient.saveDiagnosticBundle(bundle.name);
    if (path)
      showToast({
        variant: 'success',
        title: t('settings.diagnostics_bundle_saved'),
        description: path,
      });
  };
  return (
    <SettingRow
      nested
      settingId={bundle.name}
      title={new Date(bundle.createdAt).toLocaleString(getLocale())}
      description={
        <span className="wrap-anywhere">
          {bundle.name} · {formatBytes(bundle.bytes) ?? '0 B'}
        </span>
      }
    >
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="secondary"
          onClick={() => void settingsClient.revealDiagnosticBundle(bundle.name).catch(onError)}
        >
          {t('settings.diagnostics_reveal')}
        </Button>
        <Button size="sm" variant="secondary" onClick={() => void save().catch(onError)}>
          {t('settings.diagnostics_save_copy')}
        </Button>
        <Button size="sm" variant="ghost" onClick={onDelete}>
          {t('settings.diagnostics_delete')}
        </Button>
      </div>
    </SettingRow>
  );
}

export function DiagnosticBundles() {
  const [level, setLevel] = useState<BundleLevel>('standard');
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: bundlesKey });
  const bundles = useQuery({
    queryKey: bundlesKey,
    queryFn: () => settingsClient.diagnosticBundles(),
    enabled: Boolean(window.nisyro),
  });
  const create = useMutation({
    mutationFn: () => settingsClient.createDiagnosticBundle({ level }),
    onSuccess: ({ files, redactions }) => {
      showToast({
        variant: 'success',
        title: t('settings.diagnostics_bundle_created'),
        description: t('settings.diagnostics_bundle_summary', { files, redactions }),
      });
      return refresh();
    },
    onError,
  });
  const remove = useMutation({
    mutationFn: (name: string) => settingsClient.deleteDiagnosticBundle(name),
    onSuccess: refresh,
    onError,
  });
  return (
    <SettingsGroup title={t('settings.diagnostics_bundle')}>
      <SettingRow
        settingId="diagnostic-bundle"
        title={t('settings.diagnostics_bundle_create')}
        description={t('settings.diagnostics_bundle_description')}
      >
        <Button
          size="sm"
          variant="secondary"
          disabled={create.isPending || !window.nisyro}
          onClick={() => create.mutate()}
        >
          {create.isPending
            ? t('settings.diagnostics_bundle_creating')
            : t('settings.diagnostics_bundle_generate')}
        </Button>
      </SettingRow>
      <SettingRow
        nested
        settingId="diagnostic-bundle-level"
        title={t('settings.diagnostics_level')}
        description={t(levels[level].description)}
      >
        <Select value={level} onValueChange={(next) => setLevel(next as BundleLevel)}>
          <SelectTrigger aria-label={t('settings.diagnostics_level')} className="w-32">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {bundleLevels.map((item) => (
              <SelectItem key={item} value={item}>
                {t(levels[item].label)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </SettingRow>
      {bundles.data?.map((bundle) => (
        <BundleRow key={bundle.name} bundle={bundle} onDelete={() => remove.mutate(bundle.name)} />
      ))}
    </SettingsGroup>
  );
}
