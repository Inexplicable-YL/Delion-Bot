import { t as i18nT } from '../../../../core/protocol/i18n';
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
  checkout: 'review.check_out',
  track: 'review.check_out_and_track',
  detach: 'review.check_out_detached',
  branch: 'review.create_and_switch_branches',
  delete: 'review.delete_local_branch',
  tag: 'review.create_tag',
  pick: 'review.pick',
  compare: 'review.compared_to',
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
      showToast({
        variant: 'error',
        title: i18nT('review.unable_to_compare_commits'),
        description: errorMessage(cause),
      });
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
            <ContextMenuItem
              onSelect={() =>
                void addToChat(projectId, i18nT('review.git_commit', { value0: commit.hash }))
              }
            >
              {i18nT('review.add_to_chat')}
            </ContextMenuItem>
            <ContextMenuItem
              onSelect={() =>
                void addToChat(
                  projectId,
                  i18nT('review.please_explain_the_changes', {
                    value0: commit.hash,
                  }),
                )
              }
            >
              {i18nT('review.explain_changes')}
            </ContextMenuItem>
          </>
        )
      }
    >
      {(canCheckout || canDetach) && <ContextMenuSeparator />}
      {canCheckout && (
        <ContextMenuSub label={i18nT('review.check_out')}>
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
          {i18nT('review.check_out_detached')}
        </ContextMenuItem>
      )}
      <ContextMenuSeparator />
      <ContextMenuItem onSelect={() => request({ kind: 'branch', name: '' })}>
        {i18nT('review.create_branch')}
      </ContextMenuItem>
      {locals.length > 0 && (
        <ContextMenuSub label={i18nT('review.delete_branch')}>
          {locals.map((name) => (
            <ContextMenuItem key={name} onSelect={() => request({ kind: 'delete', name })}>
              {name}
            </ContextMenuItem>
          ))}
        </ContextMenuSub>
      )}
      <ContextMenuSeparator />
      <ContextMenuItem onSelect={() => request({ kind: 'tag', name: '' })}>
        {i18nT('review.create_tag_2')}
      </ContextMenuItem>
      {!commit.current && (
        <>
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={() => request({ kind: 'pick' })}>
            {i18nT('review.pick')}
          </ContextMenuItem>
        </>
      )}
      <ContextMenuSeparator />
      {remote && (
        <ContextMenuItem onSelect={() => void compare(remote, false)}>
          {i18nT('review.compare_with_remote')}
        </ContextMenuItem>
      )}
      {graph.head && (!commit.current || remote) && (
        <ContextMenuItem
          onSelect={() => void compare(commit.current && remote ? remote : 'HEAD', true)}
        >
          {i18nT('review.compare_to_consolidated_base')}
        </ContextMenuItem>
      )}
      <ContextMenuItem onSelect={() => request({ kind: 'compare', name: '' })}>
        {i18nT('review.compared_to_2')}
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
      ? i18nT('review.branch_tag_or_commit')
      : action.kind === 'branch'
        ? i18nT('review.branch_name')
        : action.kind === 'tag'
          ? i18nT('review.tag_name')
          : null;
  const title = i18nT(labels[action.kind]);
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
      if (action.kind !== 'compare')
        showToast({ variant: 'success', title: i18nT('review.completed', { value0: title }) });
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
            ? i18nT('review.apply_this_commit_to', {
                value0: branch ?? 'HEAD',
              })
            : action.kind === 'detach'
              ? i18nT('review.head_will_be_detached')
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
              <SelectTrigger aria-label={i18nT('review.mainline_parent_commit')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {parents.map((parent, index) => (
                  <SelectItem key={parent} value={String(index + 1)}>
                    {i18nT('review.main_line')}
                    {index + 1} · {parent.slice(0, 8)}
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
              {i18nT('review.cancel')}
            </Button>
            <Button
              type="submit"
              variant={action.kind === 'delete' ? 'destructive' : 'accent'}
              disabled={run.isPending || (!!input && !name.trim())}
            >
              {action.kind === 'compare' ? i18nT('review.compare') : title}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
