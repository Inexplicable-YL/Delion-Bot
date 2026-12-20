import { t as i18nT } from '../../../../core/protocol/i18n';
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
      showToast({
        variant: 'error',
        title: i18nT('review.copy_failed'),
        description: errorMessage(cause),
      }),
  );
const openUrl = (url: string) => window.open(url, '_blank', 'noopener,noreferrer');

export function CommitMenuItems({
  projectId,
  commit,
  onOpen,
  children,
  afterCopy,
}: {
  projectId: string;
  commit: Commit;
  onOpen: () => void;
  children?: ReactNode;
  afterCopy?: ReactNode;
}) {
  const { data: url } = useQuery(projectCommitUrlQuery(projectId, commit.hash, true));
  return (
    <>
      <ContextMenuItem onSelect={onOpen}>
        {children ? i18nT('review.open_changes') : i18nT('review.open_commit')}
      </ContextMenuItem>
      {url && (
        <ContextMenuItem onSelect={() => openUrl(url)}>
          {i18nT('review.open_on_github')}
        </ContextMenuItem>
      )}
      {children}
      <ContextMenuSeparator />
      <ContextMenuItem onSelect={() => void copy(commit.hash, i18nT('review.commit_hash_copied'))}>
        {i18nT('review.copy_commit_hash')}
      </ContextMenuItem>
      <ContextMenuItem
        onSelect={() => void copy(commit.message, i18nT('review.commit_message_copied'))}
      >
        {i18nT('review.copy_commit_message')}
      </ContextMenuItem>
      {afterCopy}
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
            i18nT('review.unable_to_read_change')
          ) : stats ? (
            <>
              {i18nT('review.changed')}
              {stats.files}
              {i18nT('review.files')}
              <span className="text-success">
                {stats.insertions} {i18nT('review.row_insert')}
              </span>
              ，
              <span className="text-danger">
                {stats.deletions} {i18nT('review.line_delete')}
              </span>
            </>
          ) : (
            i18nT('review.reading_change_statistics')
          )}
        </p>
        <div className="flex items-center gap-1 border-t border-line px-1.5 py-1">
          <Button
            aria-label={i18nT('review.copy_commit_hash')}
            className="font-mono"
            onClick={() => void copy(commit.hash, i18nT('review.commit_hash_copied'))}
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
                <ArrowTopRightOnSquareIcon aria-hidden className="size-3.5" />
                {i18nT('review.open_on_github')}
              </Button>
            </>
          )}
        </div>
      </HoverCardContent>
    </HoverCard>
  );
}
