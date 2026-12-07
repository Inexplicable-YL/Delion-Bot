import { useMutation, useQuery } from '@tanstack/react-query';
import { errorMessage } from '../../../../core/protocol/contract';
import { Button } from '../../../../ui/Button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../../../ui/Dialog';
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
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>已保存的授权</DialogTitle>
          <DialogClose />
        </DialogHeader>
        <DialogDescription>
          匹配这些授权时 Agent 直接执行，不再询问。撤销后，下一次相同操作会重新请求批准。
        </DialogDescription>
        <div className="mt-4 grid max-h-80 gap-2 overflow-y-auto">
          {grants.data?.length ? (
            grants.data.map((grant) => (
              <div className="flex min-w-0 items-center gap-2" key={`${grant.scope}:${grant.key}`}>
                <span className="min-w-0 flex-1 truncate text-ui-callout" title={grant.key}>
                  {grant.label || grant.key}
                  <span className="text-ink-2">
                    （{grant.scope === 'project' ? '本项目' : '本会话'}）
                  </span>
                </span>
                <Button
                  disabled={revoke.isPending}
                  onClick={() => revoke.mutate({ scope: grant.scope, key: grant.key })}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  撤销
                </Button>
              </div>
            ))
          ) : (
            <p className="text-ui-callout text-ink-2">当前没有已保存的授权。</p>
          )}
        </div>
        <DialogFooter>
          <Button onClick={() => onOpenChange(false)} size="sm" variant="secondary">
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
