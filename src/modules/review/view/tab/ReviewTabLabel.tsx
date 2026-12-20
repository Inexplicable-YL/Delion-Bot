import { t as i18nT } from '../../../../core/protocol/i18n';
import { useQuery } from '@tanstack/react-query';
import { ArrowsRightLeftIcon, LockClosedIcon } from '@heroicons/react/24/outline';
import type { ReactNode } from 'react';
import type { TabId } from '../../../../core/protocol/workbench';
import { cn } from '../../../../ui/cn';
import { useWorkspaceStore } from '../../../workspace/view';
import {
  fileTimelineQuery,
  PROJECT_TIMELINE_PAGE_SIZE,
  projectChangesQuery,
  projectCommitQuery,
  projectTimelineQuery,
} from '../queries';
import { chatStoragePath } from './chat-storage-path';
import {
  isProjectTimelineReview,
  isTimelineReview,
  parseReviewTabId,
  reviewTabTitle,
  timelineReviewSides,
  timelineSnapshotTitle,
  type ProjectTimelineReviewTarget,
  type ReviewTabTarget,
  type TimelineReviewTarget,
} from './tab-id';

type LabelProps = { className: string; preview: boolean };

function Label({
  title,
  deleted,
  readOnly,
  className,
  preview,
  children = title,
}: LabelProps & { title: string; deleted?: boolean; readOnly: boolean; children?: ReactNode }) {
  return (
    <>
      <span
        className={cn(className, deleted && 'text-danger')}
        title={
          preview
            ? i18nT('review.preview_double_click_to', {
                value0: title,
              })
            : title
        }
      >
        {children}
      </span>
      {readOnly && (
        <LockClosedIcon
          role="img"
          aria-label={i18nT('review.read_only')}
          className="size-3 shrink-0 text-ink-2"
        />
      )}
    </>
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
    <Label
      {...props}
      deleted={deleted}
      readOnly={deleted}
      title={`${name}（${deleted ? i18nT('review.deleted') : i18nT('review.working_tree')}）`}
    />
  );
}

function FileVersionLabel({
  target,
  name,
  ...props
}: LabelProps & { target: TimelineReviewTarget; name: string }) {
  const directory = useWorkspaceStore((state) => state.workspace.directory);
  const { data } = useQuery(
    fileTimelineQuery(chatStoragePath(directory, target.sessionId, target.path)),
  );
  const entries = data?.entries ?? [];
  const snapshotTitle = (id: string) =>
    timelineSnapshotTitle(
      name,
      entries.find((entry) => entry.toEventId === id),
    );
  if (target.kind === 'snapshot')
    return <Label {...props} readOnly title={snapshotTitle(target.eventId)} />;
  const [left, right] =
    target.kind === 'version'
      ? timelineReviewSides(name, target, entries)
      : [
          snapshotTitle(target.fromEventId),
          target.toEventId ? snapshotTitle(target.toEventId) : name,
        ];

  return (
    <PairLabel
      {...props}
      left={left}
      right={right}
      readOnly={target.kind !== 'comparison' || target.toEventId !== null}
    />
  );
}

function PairLabel({
  left,
  right,
  ...props
}: LabelProps & { left: string; right: string; readOnly: boolean }) {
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

function ProjectVersionLabel({
  target,
  name,
  ...props
}: LabelProps & { target: ProjectTimelineReviewTarget; name: string }) {
  const { data } = useQuery(
    projectTimelineQuery(
      target.projectId,
      target.path,
      PROJECT_TIMELINE_PAGE_SIZE,
      target.kind !== 'commit-file',
    ),
  );
  const entries = data?.local ?? [];
  const localTitle = (id: string) =>
    timelineSnapshotTitle(
      name,
      entries.find((entry) => entry.toEventId === id),
    );
  if (target.kind === 'commit-file') {
    const short = target.hash.slice(0, 8);
    return (
      <PairLabel
        {...props}
        readOnly
        left={`${name} (${target.base?.slice(0, 8) ?? `${short}^`})`}
        right={`${name} (${short})`}
      />
    );
  }
  if (target.kind === 'project-snapshot')
    return <Label {...props} readOnly title={localTitle(target.eventId)} />;
  const [left, right] =
    target.kind === 'project-version'
      ? timelineReviewSides(name, target, entries)
      : [target.from, target.to].map((ref) =>
          ref === null
            ? name
            : ref.kind === 'local'
              ? localTitle(ref.eventId)
              : `${name} (${ref.hash.slice(0, 8)})`,
        );
  return (
    <PairLabel
      {...props}
      left={left!}
      right={right!}
      readOnly={target.kind !== 'project-comparison' || target.to !== null}
    />
  );
}

function CommitLabel({
  target,
  name,
  ...props
}: LabelProps & { target: Extract<ReviewTabTarget, { kind: 'commit' }>; name: string }) {
  const { data } = useQuery(projectCommitQuery(target.projectId, target.hash, true, target.base));
  const subject = data?.commit.message.split('\n', 1)[0];
  return <Label {...props} readOnly={false} title={subject ? `${name} - ${subject}` : name} />;
}

export function reviewTabWide(tabId: TabId): boolean {
  const target = parseReviewTabId(tabId);
  return isTimelineReview(target) || isProjectTimelineReview(target);
}

export function ReviewTabLabel({ tabId, ...props }: LabelProps & { tabId: TabId }) {
  const target = parseReviewTabId(tabId);
  const name = reviewTabTitle(tabId);
  if (target?.kind === 'uncommitted')
    return <ProjectChangeLabel {...props} target={target} name={name} />;
  if (isTimelineReview(target)) return <FileVersionLabel {...props} target={target} name={name} />;
  if (isProjectTimelineReview(target))
    return <ProjectVersionLabel {...props} target={target} name={name} />;
  if (target?.kind === 'commit') return <CommitLabel {...props} target={target} name={name} />;
  return <Label {...props} readOnly={target?.kind === 'turn'} title={name} />;
}
