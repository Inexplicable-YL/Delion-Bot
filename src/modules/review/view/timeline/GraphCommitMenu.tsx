import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { errorMessage } from '../../../../core/protocol/contract';
import type { TabId } from '../../../../core/protocol/workbench';
import { Button } from '../../../../ui/Button';
import { ContextMenuItem, ContextMenuSeparator, ContextMenuSub } from '../../../../ui/ContextMenu';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '../../../../ui/Dialog';
import { Input } from '../../../../ui/Input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../../../ui/Select';
import { showToast } from '../../../../ui/Toast';
import { reviewClient } from '../client';
import { useReviewHost } from '../ReviewHost';
import { reviewTabId } from '../tab/tab-id';
import { CommitMenuItems } from './CommitHoverCard';

type Graph = Awaited<ReturnType<typeof reviewClient.projectGraph>>;
type Commit = Graph['commits'][number];
type Action = Parameters<typeof reviewClient.applyCommitAction>[0]['action'];
export type GraphRequest = {
  commit: Commit;
  action: Action | { kind: 'compare'; name: string };
  branch: string | null;
};
const labels = {
  checkout: '签出',
  track: '签出并跟踪远程分支',
  detach: '签出（已分离）',
  branch: '创建并切换分支',
  delete: '删除本地分支',
  tag: '创建标记',
  pick: '挑拣',
  compare: '相较于',
};

export function GraphCommitMenu({
  projectId,
  commit,
  graph,
  onOpen,
  onRequest,
}: {
  projectId: string;
  commit: Commit;
  graph: Graph;
  onOpen: () => void;
  onRequest: (request: GraphRequest) => void;
}) {
  const { open, addToChat } = useReviewHost();
  const { branch, upstream } = graph;
  const locals = commit.branches.filter((name) => name !== branch);
  const remotes = commit.remotes.filter(
    (name) => !commit.branches.includes(name.slice(name.indexOf('/') + 1)),
  );
  const canCheckout = locals.length > 0 || remotes.length > 0;
  const canDetach = !commit.current || branch !== null;
  const remote =
    upstream && !upstream.gone ? `refs/remotes/${upstream.remote}/${upstream.branch}` : null;
  const request = (action: GraphRequest['action']) => onRequest({ commit, action, branch });
  const compare = async (ref: string, mergeBase: boolean) => {
    try {
      const base = await reviewClient.comparisonBase({
        projectId,
        hash: commit.hash,
        ref,
        mergeBase,
      });
      open(reviewTabId({ kind: 'commit', projectId, hash: commit.hash, base }));
    } catch (cause) {
      showToast({ variant: 'error', title: '无法比较提交', description: errorMessage(cause) });
    }
  };
  return (
    <CommitMenuItems
      projectId={projectId}
      commit={commit}
      onOpen={onOpen}
      afterCopy={
        addToChat && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={() => void addToChat(projectId, `Git 提交 ${commit.hash}`)}>
              添加到聊天
            </ContextMenuItem>
            <ContextMenuItem
              onSelect={() => void addToChat(projectId, `请解释 Git 提交 ${commit.hash} 的更改。`)}
            >
              解释更改
            </ContextMenuItem>
          </>
        )
      }
    >
      {(canCheckout || canDetach) && <ContextMenuSeparator />}
      {canCheckout && (
        <ContextMenuSub label="签出">
          {locals.map((name) => (
            <ContextMenuItem key={name} onSelect={() => request({ kind: 'checkout', name })}>
              {name}
            </ContextMenuItem>
          ))}
          {remotes.map((name) => (
            <ContextMenuItem
              key={`remote:${name}`}
              onSelect={() => request({ kind: 'track', name })}
            >
              {name}
            </ContextMenuItem>
          ))}
        </ContextMenuSub>
      )}
      {canDetach && (
        <ContextMenuItem onSelect={() => request({ kind: 'detach' })}>
          签出（已分离）
        </ContextMenuItem>
      )}
      <ContextMenuSeparator />
      <ContextMenuItem onSelect={() => request({ kind: 'branch', name: '' })}>
        创建分支…
      </ContextMenuItem>
      {locals.length > 0 && (
        <ContextMenuSub label="删除分支">
          {locals.map((name) => (
            <ContextMenuItem key={name} onSelect={() => request({ kind: 'delete', name })}>
              {name}
            </ContextMenuItem>
          ))}
        </ContextMenuSub>
      )}
      <ContextMenuSeparator />
      <ContextMenuItem onSelect={() => request({ kind: 'tag', name: '' })}>
        创建标记…
      </ContextMenuItem>
      {!commit.current && (
        <>
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={() => request({ kind: 'pick' })}>挑拣</ContextMenuItem>
        </>
      )}
      <ContextMenuSeparator />
      {remote && (
        <ContextMenuItem onSelect={() => void compare(remote, false)}>与远程比较</ContextMenuItem>
      )}
      {graph.head && (!commit.current || remote) && (
        <ContextMenuItem
          onSelect={() => void compare(commit.current && remote ? remote : 'HEAD', true)}
        >
          与合并基础比较
        </ContextMenuItem>
      )}
      <ContextMenuItem onSelect={() => request({ kind: 'compare', name: '' })}>
        相较于…
      </ContextMenuItem>
    </CommitMenuItems>
  );
}

export function GraphActionDialog({
  projectId,
  request,
  onOpen,
  onClose,
  onRefresh,
}: {
  projectId: string;
  request: GraphRequest;
  onOpen: (tab: TabId) => void;
  onClose: () => void;
  onRefresh: () => void;
}) {
  const { commit, action, branch } = request;
  const { hash, parents } = commit;
  const [name, setName] = useState('name' in action ? action.name : '');
  const [mainline, setMainline] = useState('1');
  const input =
    action.kind === 'compare'
      ? '分支、标记或提交哈希'
      : action.kind === 'branch'
        ? '分支名称'
        : action.kind === 'tag'
          ? '标记名称'
          : null;
  const title = labels[action.kind];
  const run = useMutation({
    mutationFn: async () => {
      if (action.kind === 'compare') {
        const base = await reviewClient.comparisonBase({
          projectId,
          hash,
          ref: name.trim(),
          mergeBase: false,
        });
        onOpen(reviewTabId({ kind: 'commit', projectId, hash, base }));
        return;
      }
      const selected =
        action.kind === 'pick' && parents.length > 1
          ? { ...action, mainline: Number(mainline) }
          : 'name' in action
            ? { ...action, name: name.trim() }
            : action;
      await reviewClient.applyCommitAction({ projectId, hash, action: selected });
    },
    onSuccess: () => {
      if (action.kind !== 'compare') showToast({ variant: 'success', title: `${title}完成` });
      onClose();
    },
    onSettled: () => {
      if (action.kind !== 'compare') onRefresh();
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(value) => {
        if (!value && !run.isPending) onClose();
      }}
    >
      <DialogContent size="sm">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription className="my-3 wrap-anywhere">
          {action.kind === 'pick'
            ? `将此提交应用到 ${branch ?? 'HEAD'}。`
            : action.kind === 'detach'
              ? '签出后 HEAD 将与分支分离。'
              : !input && 'name' in action
                ? `${action.name} · `
                : null}
          {hash.slice(0, 8)} · {commit.message.split('\n', 1)[0]}
        </DialogDescription>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!run.isPending && (!input || name.trim())) run.mutate();
          }}
        >
          {input && (
            <Input
              aria-label={input}
              placeholder={input}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          )}
          {action.kind === 'pick' && parents.length > 1 && (
            <Select value={mainline} onValueChange={setMainline}>
              <SelectTrigger aria-label="主线父提交">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {parents.map((parent, index) => (
                  <SelectItem key={parent} value={String(index + 1)}>
                    主线 {index + 1} · {parent.slice(0, 8)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {run.error && (
            <p
              role="alert"
              className="mt-2 max-h-40 overflow-auto text-ui-subhead whitespace-pre-wrap wrap-anywhere text-danger"
            >
              {errorMessage(run.error)}
            </p>
          )}
          <DialogFooter>
            <Button variant="secondary" disabled={run.isPending} onClick={onClose}>
              取消
            </Button>
            <Button
              type="submit"
              variant={action.kind === 'delete' ? 'destructive' : 'accent'}
              disabled={run.isPending || (!!input && !name.trim())}
            >
              {action.kind === 'compare' ? '比较' : title}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
