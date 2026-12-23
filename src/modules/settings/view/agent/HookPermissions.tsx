import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { t } from '../../../../core/protocol/i18n';
import { errorMessage } from '../../../../core/protocol/contract';
import { Button } from '../../../../ui/Button';
import { ErrorText } from '../../../../ui/Alert';
import { settingsClient } from '../client';

export function HookPermissions({ ruleId }: { ruleId: string }) {
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState<string>();
  const client = useQueryClient();
  const key = ['settings', 'hook-access', ruleId];
  const query = useQuery({
    queryKey: key,
    queryFn: () => settingsClient.hookAccess({ ruleId }),
    enabled: open,
    gcTime: 0,
  });
  const revoke = useMutation({
    mutationFn: ({ record, revision }: { record: string; revision: string }) =>
      settingsClient.revokeHookAccess({ ruleId, record, revision }),
    onSuccess: (next) => {
      client.setQueryData(key, next);
      setConfirm(undefined);
    },
    onError: () => {
      setConfirm(undefined);
      void query.refetch();
    },
  });
  const error = query.error ?? revoke.error;
  const data = query.data;
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer text-ui-body">{t('settings.hook_remembered')}</summary>
      <div className="grid gap-2 pt-2">
        {error && <ErrorText>{errorMessage(error)}</ErrorText>}
        {query.isPending && <span>{t('settings.hook_loading')}</span>}
        {data?.entries.length === 0 && (
          <span className="text-ui-subhead text-ink-2">{t('settings.hook_no_grants')}</span>
        )}
        {data?.entries.map(({ author, record, policy }) => (
          <div key={record} className="grid gap-1 text-ui-subhead">
            <div className="flex items-center justify-between gap-2">
              <span className="min-w-0 break-all">
                {[
                  t('settings.hook_destination_' + author.destination),
                  author.sessionId ?? author.directory ?? author.projectId,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
              {confirm === record ? (
                <div className="flex gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={revoke.isPending}
                    onClick={() => setConfirm(undefined)}
                  >
                    {t('settings.cancel')}
                  </Button>
                  <Button
                    size="sm"
                    variant="destructive"
                    disabled={revoke.isPending}
                    onClick={() => revoke.mutate({ record, revision: data.revision })}
                  >
                    {t('settings.hook_revoke')}
                  </Button>
                </div>
              ) : (
                <Button size="sm" variant="secondary" onClick={() => setConfirm(record)}>
                  {t('settings.hook_revoke')}
                </Button>
              )}
            </div>
            <pre className="whitespace-pre-wrap break-all font-mono text-ink-2">
              {JSON.stringify(
                Object.fromEntries(Object.entries(policy).filter(([, value]) => value?.length)),
                null,
                2,
              )}
            </pre>
          </div>
        ))}
      </div>
    </details>
  );
}
