import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import {
  ArrowDownTrayIcon,
  ArrowPathIcon,
  ArrowUpTrayIcon,
  CloudArrowDownIcon,
  CloudArrowUpIcon,
} from '@heroicons/react/24/outline';
import { errorMessage } from '../../../../core/protocol/contract';
import { Button } from '../../../../ui/Button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '../../../../ui/Dialog';
import { IconButton } from '../../../../ui/IconButton';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../../../ui/Select';
import { showToast } from '../../../../ui/Toast';
import { reviewClient } from '../client';

type Action = Parameters<typeof reviewClient.syncGitBranch>[0]['action'];
type Graph = Awaited<ReturnType<typeof reviewClient.projectGraph>>;
const labels = { fetch: '抓取', pull: '拉取', push: '推送', publish: '发布分支' };

export function GraphSyncActions({
  projectId,
  graph,
  onRefresh,
}: {
  projectId: string;
  graph: Graph;
  onRefresh: () => void;
}) {
  const { branch, upstream, remoteNames, head } = graph;
  const [pending, setPending] = useState<Exclude<Action, { kind: 'fetch' }> | null>(null);
  const sync = useMutation({
    mutationFn: (action: Action) => reviewClient.syncGitBranch({ projectId, action }),
    onSuccess: (_, action) =>
      showToast({ variant: 'success', title: `${labels[action.kind]}完成` }),
    onError: (cause, action) =>
      showToast({
        variant: 'error',
        title: `${labels[action.kind]}失败`,
        description: errorMessage(cause),
      }),
    onSettled: onRefresh,
  });
  const kind = upstream ? 'push' : 'publish';
  const remote = upstream?.remote ?? remoteNames[0];
  const target = upstream?.branch ?? branch;
  const destination =
    branch && remote && target && head && remoteNames.includes(remote)
      ? { branch, remote, target }
      : null;
  const unavailable = !remoteNames.length
    ? '未配置远程仓库'
    : !head
      ? '尚无提交'
      : !branch
        ? 'HEAD 已分离'
        : '未配置远程上游';
  const buttons = [
    {
      kind: 'fetch',
      Icon: CloudArrowDownIcon,
      enabled: remoteNames.length > 0,
      title: '抓取所有远程仓库',
    },
    {
      kind: 'pull',
      Icon: ArrowDownTrayIcon,
      enabled: destination && upstream && !upstream.gone,
      title: upstream?.gone
        ? '上游分支已不存在'
        : upstream
          ? `快进拉取 ${remote}/${target}`
          : '拉取',
    },
    {
      kind,
      Icon: upstream ? ArrowUpTrayIcon : CloudArrowUpIcon,
      enabled: destination,
      title: upstream ? `推送到 ${remote}/${target}` : '发布分支',
    },
  ] as const;
  return (
    <>
      {buttons.map(({ kind, Icon, enabled, title }) => {
        const busy = sync.isPending && sync.variables.kind === kind;
        return (
          <span
            key={kind}
            title={
              enabled || (kind === 'pull' && upstream?.gone) ? title : `${title}：${unavailable}`
            }
          >
            <IconButton
              aria-label={labels[kind]}
              aria-busy={busy}
              size="xs"
              disabled={!enabled || sync.isPending}
              onClick={() => {
                if (kind === 'fetch') sync.mutate({ kind });
                else if (destination) {
                  if (kind === 'pull') sync.mutate({ kind, ...destination });
                  else setPending({ kind, ...destination });
                }
              }}
            >
              {busy ? <ArrowPathIcon className="motion-safe:animate-spin" /> : <Icon />}
            </IconButton>
          </span>
        );
      })}
      {pending && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setPending(null);
          }}
        >
          <DialogContent size="sm">
            <DialogTitle>{labels[pending.kind]}</DialogTitle>
            <DialogDescription className="my-3 wrap-anywhere">
              将本地分支 {pending.branch} 推送到 {pending.remote}/{pending.target}
              {pending.kind === 'publish' ? '，并设置为上游分支' : ''}。
            </DialogDescription>
            {pending.kind === 'publish' && remoteNames.length > 1 && (
              <Select
                value={pending.remote}
                onValueChange={(remote) => setPending({ ...pending, remote })}
              >
                <SelectTrigger aria-label="远程仓库">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {remoteNames.map((name) => (
                    <SelectItem key={name} value={name}>
                      {name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <DialogFooter>
              <Button variant="secondary" onClick={() => setPending(null)}>
                取消
              </Button>
              <Button
                variant="accent"
                onClick={() => {
                  sync.mutate(pending);
                  setPending(null);
                }}
              >
                {labels[pending.kind]}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
