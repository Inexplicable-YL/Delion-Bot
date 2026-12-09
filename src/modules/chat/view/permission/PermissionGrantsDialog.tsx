import { KeyIcon } from '@heroicons/react/24/outline';
import { useMutation, useQuery } from '@tanstack/react-query';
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
  const grants = useQuery({
    queryKey: ['chat', 'permission-grants', sessionId],
    queryFn: () => chatClient.permissionGrants(sessionId),
    enabled: open && Boolean(window.delionBot),
  });
  const revoke = useMutation({
    mutationFn: (grant: { scope: 'session' | 'project'; key: string }) =>
      chatClient.revokePermissionGrant({ sessionId, ...grant }),
    onSuccess: () => void grants.refetch(),
    onError: (cause) =>
      showToast({ variant: 'error', title: '撤销授权失败', description: errorMessage(cause) }),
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
          <DialogTitle>授权记录</DialogTitle>
          <DialogClose />
        </DialogHeader>
        {savedGrants.length > 0 ? (
          <div
            className="mt-2 min-h-0 space-y-2.5 overflow-y-auto overscroll-contain p-px"
            data-slot="permission-grants-content"
          >
            {(['session', 'project'] as const).map((scope) => {
              const entries = savedGrants.filter((grant) => grant.scope === scope);
              if (entries.length === 0) return null;
              return (
                <div key={scope}>
                  {scope === 'project' && (
                    <h3 className="mb-1 px-1 text-ui-caption text-ink-2">本项目</h3>
                  )}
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
                            aria-label={`撤销 ${label || key}`}
                            disabled={revoke.isPending}
                            onClick={() => revoke.mutate({ scope, key })}
                            size="sm"
                            variant="ghost"
                          >
                            撤销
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
            aria-label="正在加载授权"
            className="grid place-items-center py-5 text-ink-2"
            role="status"
          >
            <Spinner />
          </div>
        ) : grants.isError ? (
          <Callout className="mt-2" role="alert">
            加载授权失败
          </Callout>
        ) : (
          <EmptyState className="p-4" icon={KeyIcon} title="暂无授权记录" />
        )}
      </DialogContent>
    </Dialog>
  );
}
