import { t as i18nT } from '../../../../core/protocol/i18n';
import { KeyIcon } from '@heroicons/react/24/outline';
import { useState } from 'react';
import { SegmentedControl } from '../../../../ui/SegmentedControl';
import { PermissionActivityList } from './PermissionActivityList';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { errorMessage } from '../../../../core/protocol/contract';
import { Callout } from '../../../../ui/Alert';
import { Button } from '../../../../ui/Button';
import { Card } from '../../../../ui/Card';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '../../../../ui/Dialog';
import { EmptyState } from '../../../../ui/EmptyState';
import { Spinner } from '../../../../ui/Spinner';
import { showToast } from '../../../../ui/Toast';
import { chatClient } from '../client';

export function PermissionGrantsDialog({
  sessionId,
  open,
  onOpenChange,
}: {
  sessionId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [tab, setTab] = useState<'grants' | 'activity'>('grants');
  const client = useQueryClient();
  const grants = useQuery({
    queryKey: ['chat', 'permission-grants', sessionId],
    queryFn: () => chatClient.permissionGrants(sessionId),
    enabled: open && Boolean(window.nisyro),
  });
  const revoke = useMutation({
    mutationFn: (grant: { scope: 'session' | 'project'; key: string }) =>
      chatClient.revokePermissionGrant({ sessionId, ...grant }),
    onSuccess: () => void client.invalidateQueries({ queryKey: ['chat', 'permission-grants'] }),
    onError: (cause) =>
      showToast({
        variant: 'error',
        title: i18nT('chat.failed_to_revoke_authorization'),
        description: errorMessage(cause),
      }),
  });
  const savedGrants = grants.data ?? [];
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        className="flex max-h-permission-grants flex-col overflow-hidden p-4"
        size="md"
      >
        <DialogHeader className="shrink-0">
          <DialogTitle>{i18nT('chat.authorization_record')}</DialogTitle>
          <DialogClose />
        </DialogHeader>
        <SegmentedControl
          aria-label={i18nT('chat.authorization_record')}
          className="mt-2 shrink-0 self-start"
          options={['grants', 'activity'] as const}
          labels={{
            grants: i18nT('chat.permission_saved'),
            activity: i18nT('chat.permission_recent'),
          }}
          value={tab}
          onChange={setTab}
        />
        {tab === 'activity' ? (
          <PermissionActivityList sessionId={sessionId} />
        ) : savedGrants.length > 0 ? (
          <div
            className="mt-2 min-h-0 space-y-2.5 overflow-y-auto overscroll-contain p-px"
            data-slot="permission-grants-content"
          >
            <p className="px-1 text-ui-caption text-ink-2">
              {i18nT('chat.permission_revoke_hint')}
            </p>
            {(['session', 'project'] as const).map((scope) => {
              const entries = savedGrants.filter((grant) => grant.scope === scope);
              if (entries.length === 0) return null;
              return (
                <div key={scope}>
                  <h3 className="mb-1 px-1 text-ui-caption text-ink-2">
                    {scope === 'project' ? i18nT('chat.this_project') : i18nT('chat.this_session')}
                  </h3>
                  <ul className="grid gap-1.5" role="list">
                    {entries.map(({ key, label }) => (
                      <Card
                        asChild
                        className="flex items-center gap-2 px-3 py-1.5 dark:shadow-hairline"
                        key={key}
                        variant="inset"
                      >
                        <li>
                          <p className="min-w-0 flex-1 text-ui-callout wrap-anywhere" dir="auto">
                            {label || key}
                          </p>
                          <Button
                            aria-label={i18nT('chat.undo', { value0: label || key })}
                            disabled={revoke.isPending}
                            onClick={() => revoke.mutate({ scope, key })}
                            size="sm"
                            variant="ghost"
                          >
                            {i18nT('chat.revoke')}
                          </Button>
                        </li>
                      </Card>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
        ) : grants.isPending ? (
          <div
            aria-label={i18nT('chat.loading_authorization')}
            className="grid place-items-center py-5 text-ink-2"
            role="status"
          >
            <Spinner />
          </div>
        ) : grants.isError ? (
          <Callout className="mt-2" role="alert">
            {i18nT('chat.failed_to_load_authorization')}
          </Callout>
        ) : (
          <EmptyState
            className="p-4"
            icon={KeyIcon}
            title={i18nT('chat.no_authorization_record_yet')}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
