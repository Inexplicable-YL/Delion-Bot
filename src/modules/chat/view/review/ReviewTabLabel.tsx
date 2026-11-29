import { useQuery } from '@tanstack/react-query';
import { ArrowsRightLeftIcon } from '@heroicons/react/24/outline';
import type { ReactNode } from 'react';
import type { TabId } from '../../../../app/module';
import { cn } from '../../../../ui/cn';
import { storageJoin, useWorkspaceStore } from '../../../workspace/view';
import { fileTimelineQuery, projectChangesQuery } from './review-queries';
import {
  parseReviewTabId,
  reviewTabTitle,
  timelineReviewSides,
  type ReviewTabTarget,
} from './tab-id';

type LabelProps = { className: string; preview: boolean };

function Label({
  title,
  deleted,
  className,
  preview,
  children = title,
}: LabelProps & { title: string; deleted?: boolean; children?: ReactNode }) {
  return (
    <span
      className={cn(className, deleted && 'text-danger')}
      title={preview ? `${title}（预览，双击保留）` : title}
    >
      {children}
    </span>
  );
}

function ProjectChangeLabel({
  target,
  name,
  ...props
}: LabelProps & { target: Extract<ReviewTabTarget, { kind: 'uncommitted' }>; name: string }) {
  const { data: status } = useQuery({
    ...projectChangesQuery(target.projectId),
    select: (summary) => summary.files.find((file) => file.path === target.path)?.status,
  });
  const deleted = status === 'deleted';
  return (
    <Label {...props} deleted={deleted} title={`${name}（${deleted ? '已删除' : '工作树'}）`} />
  );
}

function FileVersionLabel({
  target,
  name,
  ...props
}: LabelProps & { target: Extract<ReviewTabTarget, { kind: 'version' }>; name: string }) {
  const directory = useWorkspaceStore((state) => state.workspace.directory);
  const [root, ...parts] = target.path.split('/');
  const path =
    directory && (root === 'share' || root === 'privacy')
      ? storageJoin(
          directory,
          root === 'share' ? 'chat-share' : 'chat-sessions',
          target.sessionId,
          ...parts,
        )
      : null;
  const { data } = useQuery(fileTimelineQuery(path));
  const [left, right] = timelineReviewSides(name, target, data?.entries ?? []);
  return (
    <Label {...props} title={`${left} ↔ ${right}`}>
      {left}
      <ArrowsRightLeftIcon
        aria-hidden
        className="mx-0.5 inline-block size-3 align-middle text-ink-2"
      />
      <span className="sr-only">{' ↔ '}</span>
      {right}
    </Label>
  );
}

export function ReviewTabLabel({ tabId, ...props }: LabelProps & { tabId: TabId }) {
  const target = parseReviewTabId(tabId);
  const name = reviewTabTitle(tabId);
  if (target?.kind === 'uncommitted')
    return <ProjectChangeLabel {...props} target={target} name={name} />;
  if (target?.kind === 'version')
    return <FileVersionLabel {...props} target={target} name={name} />;
  return <Label {...props} title={name} />;
}
