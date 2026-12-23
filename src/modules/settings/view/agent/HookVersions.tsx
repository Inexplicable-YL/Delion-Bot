import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { settingsClient } from '../client';
import { t } from '../../../../core/protocol/i18n';
import { errorMessage } from '../../../../core/protocol/contract';
import { Button } from '../../../../ui/Button';
import { SettingRow } from '../../../../ui/SettingRow';
import { SettingsGroup } from '../../../../ui/SettingsGroup';
import { ErrorText } from '../../../../ui/Alert';

interface Props {
  projectId: string | null;
  revision: string;
  onRestore: (text: string) => void;
}

export function HookVersions({ projectId, revision, onRestore }: Props) {
  const [open, setOpen] = useState(false);
  const [clear, setClear] = useState(false);
  const client = useQueryClient();
  const queryKey = ['settings', 'hook-versions', projectId, revision];
  const versions = useQuery({
    queryKey,
    queryFn: () => settingsClient.hookVersions(projectId),
    enabled: open,
    gcTime: 0,
  });
  const load = useMutation({
    mutationFn: (id: string) =>
      settingsClient.hookVersion({ projectId, revision: versions.data!.revision, id }),
    onSuccess: onRestore,
    gcTime: 0,
    onError: () => void versions.refetch(),
  });
  const remove = useMutation({
    mutationFn: () =>
      settingsClient.clearHookVersions({ projectId, revision: versions.data!.revision }),
    onSuccess: (next) => {
      client.setQueryData(queryKey, next);
      setClear(false);
    },
    onError: () => void versions.refetch(),
  });
  const busy = load.isPending || remove.isPending;
  const error = versions.error ?? load.error ?? remove.error;
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer text-ui-body">{t('settings.hook_versions')}</summary>
      {open && (
        <div className="grid gap-2 pt-3">
          <p className="text-ui-subhead text-ink-2">{t('settings.hook_versions_hint')}</p>
          {error && <ErrorText>{errorMessage(error)}</ErrorText>}
          {versions.data &&
            (versions.data.entries.length ? (
              <SettingsGroup
                action={
                  <div className="flex gap-2">
                    {clear && (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => setClear(false)}
                      >
                        {t('settings.cancel')}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant={clear ? 'destructive' : 'ghost'}
                      disabled={busy}
                      onClick={() => (clear ? remove.mutate() : setClear(true))}
                    >
                      {t(clear ? 'settings.hook_versions_confirm' : 'settings.hook_versions_clear')}
                    </Button>
                  </div>
                }
                title={t('settings.hook_versions')}
              >
                {versions.data.entries.map((entry) => (
                  <SettingRow
                    key={entry.id}
                    settingId={entry.id}
                    title={new Date(entry.at).toLocaleString()}
                    description={entry.events.join(' · ') || 'hooks.json'}
                  >
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy}
                      onClick={() => load.mutate(entry.id)}
                    >
                      {t('settings.hook_version_open')}
                    </Button>
                  </SettingRow>
                ))}
              </SettingsGroup>
            ) : (
              <p className="text-ui-body">{t('settings.hook_versions_empty')}</p>
            ))}
        </div>
      )}
    </details>
  );
}
