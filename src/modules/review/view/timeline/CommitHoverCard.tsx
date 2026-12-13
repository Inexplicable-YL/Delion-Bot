import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowTopRightOnSquareIcon,
  ClockIcon,
  DocumentDuplicateIcon,
} from '@heroicons/react/24/outline';
import { errorMessage } from '../../../../core/protocol/contract';
import { Button } from '../../../../ui/Button';
import { ContextMenuItem, ContextMenuSeparator } from '../../../../ui/ContextMenu';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '../../../../ui/HoverCard';
import { showToast } from '../../../../ui/Toast';
import { reviewClient } from '../client';
import { projectCommitQuery, projectCommitUrlQuery } from '../queries';
import { relativeTime } from './TimelineSection';

type Commit = NonNullable<
  Awaited<ReturnType<typeof reviewClient.projectTimeline>>['git']
>['commits'][number];

const commitTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'long', timeStyle: 'short' });

const copy = (text: string, title: string) =>
  navigator.clipboard.writeText(text).then(
    () => showToast({ variant: 'success', title }),
    (cause: unknown) =>
      showToast({ variant: 'error', title: '复制失败', description: errorMessage(cause) }),
  );
const openUrl = (url: string) => window.open(url, '_blank', 'noopener,noreferrer');

export function CommitMenuItems({
  projectId,
  commit,
  onOpen,
  children,
}: {
  projectId: string;
  commit: Commit;
  onOpen: () => void;
  children?: ReactNode;
}) {
  const openOnGitHub = () =>
    reviewClient.projectCommitUrl({ projectId, hash: commit.hash }).then(
      (url) =>
        url ? openUrl(url) : showToast({ variant: 'error', title: '没有找到 GitHub 远程仓库' }),
      (cause: unknown) =>
        showToast({ variant: 'error', title: '无法打开 GitHub', description: errorMessage(cause) }),
    );
  return (
    <>
      <ContextMenuItem onSelect={onOpen}>打开提交</ContextMenuItem>
      <ContextMenuItem onSelect={() => void openOnGitHub()}>在 GitHub 上打开</ContextMenuItem>
      {children}
      <ContextMenuSeparator />
      <ContextMenuItem onSelect={() => void copy(commit.hash, '已复制提交哈希')}>
        复制提交哈希
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => void copy(commit.message, '已复制提交消息')}>
        复制提交消息
      </ContextMenuItem>
    </>
  );
}

export function CommitHoverCard({
  projectId,
  commit,
  now,
  references,
  children,
}: {
  projectId: string;
  commit: Commit;
  now: number;
  references?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const details = useQuery(projectCommitQuery(projectId, commit.hash, open));
  const url = useQuery(projectCommitUrlQuery(projectId, commit.hash, open));
  const [subject = '', ...rest] = commit.message.split('\n');
  const body = rest.join('\n').trim();
  const at = Date.parse(commit.at);
  const stats = details.data?.stats;
  return (
    <HoverCard closeDelay={150} onOpenChange={setOpen} open={open} openDelay={500}>
      <HoverCardTrigger asChild>{children}</HoverCardTrigger>
      <HoverCardContent align="start" className="w-96 gap-0 p-0" side="right" sideOffset={8}>
        <div className="grid gap-2 px-3 pt-3 pb-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <span
              aria-hidden
              className="grid size-6 shrink-0 place-items-center rounded-full bg-hover-strong text-ui-caption text-ink"
            >
              {commit.author.trim().charAt(0).toUpperCase() || '?'}
            </span>
            <span className="min-w-0 truncate text-ui-headline text-ink" title={commit.email}>
              {commit.author}
            </span>
            <span className="flex shrink-0 items-center gap-1 text-ink-2">
              <ClockIcon aria-hidden className="size-3.5" />
              <time dateTime={commit.at}>
                {relativeTime(at, now)}（{commitTime.format(at)}）
              </time>
            </span>
          </div>
          <p className="text-ui-body wrap-anywhere text-ink">{subject}</p>
          {references}
          {body && (
            <p className="max-h-48 overflow-y-auto whitespace-pre-wrap text-ui-callout wrap-anywhere text-ink-2">
              {body}
            </p>
          )}
        </div>
        <p className="border-t border-line px-3 py-2 text-ink-2 tabular-nums" role="status">
          {details.error ? (
            '无法读取改动统计'
          ) : stats ? (
            <>
              已更改 {stats.files} 个文件，
              <span className="text-success">{stats.insertions} 行插入(+)</span>，
              <span className="text-danger">{stats.deletions} 行删除(-)</span>
            </>
          ) : (
            '正在读取改动统计…'
          )}
        </p>
        <div className="flex items-center gap-1 border-t border-line px-1.5 py-1">
          <Button
            aria-label="复制提交哈希"
            className="font-mono"
            onClick={() => void copy(commit.hash, '已复制提交哈希')}
            size="sm"
            title={commit.hash}
            variant="ghost"
          >
            {commit.hash.slice(0, 7)}
            <DocumentDuplicateIcon aria-hidden className="size-3.5" />
          </Button>
          {url.data && (
            <>
              <span aria-hidden className="h-4 w-px bg-line" />
              <Button onClick={() => openUrl(url.data!)} size="sm" variant="ghost">
                <ArrowTopRightOnSquareIcon aria-hidden className="size-3.5" />在 GitHub 上打开
              </Button>
            </>
          )}
        </div>
      </HoverCardContent>
    </HoverCard>
  );
}
