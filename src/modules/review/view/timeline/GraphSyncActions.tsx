import { t as i18nT } from '../../../../core/protocol/i18n';
import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { ArrowPathIcon, ArrowUpIcon, CloudIcon } from '@heroicons/react/24/outline';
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
const labels = {
  fetch: 'review.crawl',
  pull: 'review.pull',
  push: 'review.push',
  publish: 'review.release_branch',
};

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
      showToast({
        variant: 'success',
        title: i18nT('review.completed', { value0: i18nT(labels[action.kind]) }),
      }),
    onError: (cause, action) =>
      showToast({
        variant: 'error',
        title: i18nT('review.failed', { value0: i18nT(labels[action.kind]) }),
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
    ? i18nT('review.the_remote_warehouse_is')
    : !head
      ? i18nT('review.no_submissions_yet')
      : !branch
        ? i18nT('review.head_detached')
        : i18nT('review.remote_upstream_not_configured');

  const buttons = [
    {
      kind: 'fetch',
      enabled: remoteNames.length > 0,
      title: i18nT('review.fetch_all_remote_repositories'),
    },
    {
      kind: 'pull',
      enabled: destination && upstream && !upstream.gone,
      title: upstream?.gone
        ? i18nT('review.the_upstream_branch_no')
        : upstream
          ? i18nT('review.fast_forward_pull', { value0: remote, value1: target })
          : i18nT('review.pull'),
    },
    {
      kind,
      enabled: destination,
      title: upstream
        ? i18nT('review.push_to_2', { value0: remote, value1: target })
        : i18nT('review.release_branch'),
    },
  ] as const;
  return (
    <>
      {buttons.map(({ kind, enabled, title }) => {
        const busy = sync.isPending && sync.variables.kind === kind;
        return (
          <span
            key={kind}
            title={
              enabled || (kind === 'pull' && upstream?.gone) ? title : `${title}：${unavailable}`
            }
          >
            <IconButton
              aria-label={i18nT(labels[kind])}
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
              {busy ? (
                <ArrowPathIcon className="motion-safe:animate-spin" />
              ) : kind === 'publish' ? (
                <span aria-hidden className="relative size-4">
                  <CloudIcon className="absolute -top-0.5 -left-0.5 [clip-path:polygon(0_0,100%_0,100%_50%,50%_50%,50%_100%,0_100%)]" />
                  <span className="absolute -right-0.5 -bottom-0.5 grid size-2.5 place-items-center rounded-full bg-current">
                    <ArrowUpIcon className="size-2! stroke-[3] text-canvas" />
                  </span>
                </span>
              ) : (
                <svg
                  aria-hidden
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.25"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M8 1v9" strokeDasharray={kind === 'fetch' ? '1 3' : undefined} />
                  <path d={kind === 'push' ? 'M4 5l4-4 4 4' : 'M4 6l4 4 4-4'} />
                  <path d="M1.5 13.5h4.75m3.5 0h4.75" />
                  <circle cx="8" cy="13.5" r="1.75" />
                </svg>
              )}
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
            <DialogTitle>{i18nT(labels[pending.kind])}</DialogTitle>
            <DialogDescription className="my-3 wrap-anywhere">
              {i18nT('review.branch_local')}
              {pending.branch} {i18nT('review.push_to')} {pending.remote}/{pending.target}
              {pending.kind === 'publish' ? i18nT('review.and_set_it_as') : ''}。
            </DialogDescription>
            {pending.kind === 'publish' && remoteNames.length > 1 && (
              <Select
                value={pending.remote}
                onValueChange={(remote) => setPending({ ...pending, remote })}
              >
                <SelectTrigger aria-label={i18nT('review.remote_warehouse')}>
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
                {i18nT('review.cancel')}
              </Button>
              <Button
                variant="accent"
                onClick={() => {
                  sync.mutate(pending);
                  setPending(null);
                }}
              >
                {i18nT(labels[pending.kind])}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
