import { intlDateTimeFormat, t as i18nT } from '../../../../core/protocol/i18n';
import type { TabId } from '../../../../core/protocol/workbench';
import type { reviewClient } from '../client';

export type ProjectVersionRef = Parameters<
  typeof reviewClient.compareProjectFileVersions
>[0]['from'];

type FileTimelineEntry = NonNullable<
  Awaited<ReturnType<typeof reviewClient.fileTimeline>>
>['entries'][number];

export type TimelineReviewTarget =
  | { kind: 'version'; sessionId: string; fromEventId: string; toEventId: string; path: string }
  | { kind: 'snapshot'; sessionId: string; eventId: string; path: string }
  | {
      kind: 'comparison';
      sessionId: string;
      fromEventId: string;
      toEventId: string | null;
      path: string;
    };

export type ProjectTimelineReviewTarget =
  | {
      kind: 'project-version';
      projectId: string;
      fromEventId: string;
      toEventId: string;
      path: string;
    }
  | { kind: 'project-snapshot'; projectId: string; eventId: string; path: string }
  | {
      kind: 'project-comparison';
      projectId: string;
      from: ProjectVersionRef;
      to: ProjectVersionRef | null;
      path: string;
    }
  | {
      kind: 'commit-file';
      projectId: string;
      hash: string;
      base?: string;
      oldPath?: string;
      file?: string;
      path: string;
    };

type FileHistoryTarget = TimelineReviewTarget | ProjectTimelineReviewTarget;

export type SnapshotReviewTarget = Extract<
  FileHistoryTarget,
  { kind: 'snapshot' | 'project-snapshot' }
>;

type DiffReviewTarget =
  | Exclude<FileHistoryTarget, SnapshotReviewTarget>
  | { kind: 'turn'; sessionId: string; turnId: string; path: string }
  | { kind: 'uncommitted'; projectId: string; path: string };

export type ReviewTabTarget =
  | SnapshotReviewTarget
  | DiffReviewTarget
  | { kind: 'commit'; projectId: string; hash: string; base?: string };

export function isTimelineReview(target: ReviewTabTarget | null): target is TimelineReviewTarget {
  return target?.kind === 'version' || target?.kind === 'snapshot' || target?.kind === 'comparison';
}

export function isProjectTimelineReview(
  target: ReviewTabTarget | null,
): target is ProjectTimelineReviewTarget {
  return (
    target?.kind === 'project-version' ||
    target?.kind === 'project-snapshot' ||
    target?.kind === 'project-comparison' ||
    target?.kind === 'commit-file'
  );
}

const TURN_PAYLOAD = /^([0-9a-f-]{36}):([0-9a-f-]{36}):([\s\S]+)$/;
const VERSION_PAYLOAD = /^([0-9a-f-]{36}):version:([0-9a-f]{40}):([0-9a-f]{40}):([\s\S]+)$/;
const SNAPSHOT_PAYLOAD = /^([0-9a-f-]{36}):snapshot:([0-9a-f]{40}):([\s\S]+)$/;
const COMPARISON_PAYLOAD =
  /^([0-9a-f-]{36}):comparison:([0-9a-f]{40}):([0-9a-f]{40}|current):([\s\S]+)$/;
const UNCOMMITTED_PAYLOAD = /^([0-9a-f-]{36}):uncommitted:([\s\S]+)$/;
const PROJECT_VERSION_PAYLOAD =
  /^([0-9a-f-]{36}):project-version:([0-9a-f]{40}):([0-9a-f]{40}):([\s\S]+)$/;
const PROJECT_SNAPSHOT_PAYLOAD = /^([0-9a-f-]{36}):project-snapshot:([0-9a-f]{40}):([\s\S]+)$/;
const PROJECT_COMPARISON_PAYLOAD =
  /^([0-9a-f-]{36}):project-comparison:([lg][0-9a-f]{40,64}):([lg][0-9a-f]{40,64}|current):([\s\S]+)$/;
const COMMIT_FILE_PAYLOAD =
  /^([0-9a-f-]{36}):commit-file:(?:([0-9a-f]{40,64})\.\.)?([0-9a-f]{40,64}):([^:]*):([^:]*):([\s\S]+)$/;
const COMMIT_PAYLOAD = /^([0-9a-f-]{36}):commit:(?:([0-9a-f]{40,64})\.\.)?([0-9a-f]{40,64})$/;

const refId = (ref: ProjectVersionRef | null) =>
  ref === null ? 'current' : ref.kind === 'local' ? `l${ref.eventId}` : `g${ref.hash}`;
const parseRef = (id: string): ProjectVersionRef | null =>
  id === 'current'
    ? null
    : id.startsWith('l')
      ? { kind: 'local', eventId: id.slice(1) }
      : { kind: 'git', hash: id.slice(1) };

const decoders: readonly {
  pattern: RegExp;
  decode(match: RegExpExecArray): ReviewTabTarget;
}[] = [
  {
    pattern: COMMIT_PAYLOAD,
    decode: ([, projectId, base, hash]) => ({
      kind: 'commit',
      projectId: projectId!,
      hash: hash!,
      ...(base && { base }),
    }),
  },
  {
    pattern: COMMIT_FILE_PAYLOAD,
    decode: ([, projectId, base, hash, oldPath, file, path]) => ({
      kind: 'commit-file',
      ...(base && { base }),
      projectId: projectId!,
      hash: hash!,
      ...(oldPath && { oldPath: decodeURIComponent(oldPath) }),
      ...(file && { file: decodeURIComponent(file) }),
      path: path!,
    }),
  },
  {
    pattern: PROJECT_VERSION_PAYLOAD,
    decode: ([, projectId, fromEventId, toEventId, path]) => ({
      kind: 'project-version',
      projectId: projectId!,
      fromEventId: fromEventId!,
      toEventId: toEventId!,
      path: path!,
    }),
  },
  {
    pattern: PROJECT_SNAPSHOT_PAYLOAD,
    decode: ([, projectId, eventId, path]) => ({
      kind: 'project-snapshot',
      projectId: projectId!,
      eventId: eventId!,
      path: path!,
    }),
  },
  {
    pattern: PROJECT_COMPARISON_PAYLOAD,
    decode: ([, projectId, from, to, path]) => ({
      kind: 'project-comparison',
      projectId: projectId!,
      from: parseRef(from!)!,
      to: parseRef(to!),
      path: path!,
    }),
  },
  {
    pattern: SNAPSHOT_PAYLOAD,
    decode: ([, sessionId, eventId, path]) => ({
      kind: 'snapshot',
      sessionId: sessionId!,
      eventId: eventId!,
      path: path!,
    }),
  },
  {
    pattern: COMPARISON_PAYLOAD,
    decode: ([, sessionId, fromEventId, toEventId, path]) => ({
      kind: 'comparison',
      sessionId: sessionId!,
      fromEventId: fromEventId!,
      toEventId: toEventId === 'current' ? null : toEventId!,
      path: path!,
    }),
  },
  {
    pattern: VERSION_PAYLOAD,
    decode: ([, sessionId, fromEventId, toEventId, path]) => ({
      kind: 'version',
      sessionId: sessionId!,
      fromEventId: fromEventId!,
      toEventId: toEventId!,
      path: path!,
    }),
  },
  {
    pattern: UNCOMMITTED_PAYLOAD,
    decode: ([, projectId, path]) => ({ kind: 'uncommitted', projectId: projectId!, path: path! }),
  },
  {
    pattern: TURN_PAYLOAD,
    decode: ([, sessionId, turnId, path]) => ({
      kind: 'turn',
      sessionId: sessionId!,
      turnId: turnId!,
      path: path!,
    }),
  },
];

export function reviewTabId(target: ReviewTabTarget): TabId {
  switch (target.kind) {
    case 'turn':
      return `review:${target.sessionId}:${target.turnId}:${target.path}`;
    case 'version':
      return `review:${target.sessionId}:version:${target.fromEventId}:${target.toEventId}:${target.path}`;
    case 'snapshot':
      return `review:${target.sessionId}:snapshot:${target.eventId}:${target.path}`;
    case 'comparison':
      return `review:${target.sessionId}:comparison:${target.fromEventId}:${target.toEventId ?? 'current'}:${target.path}`;
    case 'uncommitted':
      return `review:${target.projectId}:uncommitted:${target.path}`;
    case 'project-version':
      return `review:${target.projectId}:project-version:${target.fromEventId}:${target.toEventId}:${target.path}`;
    case 'project-snapshot':
      return `review:${target.projectId}:project-snapshot:${target.eventId}:${target.path}`;
    case 'project-comparison':
      return `review:${target.projectId}:project-comparison:${refId(target.from)}:${refId(target.to)}:${target.path}`;
    case 'commit-file':
      return `review:${target.projectId}:commit-file:${target.base ? `${target.base}..` : ''}${target.hash}:${encodeURIComponent(target.oldPath ?? '')}:${encodeURIComponent(target.file ?? '')}:${target.path}`;
    case 'commit':
      return `review:${target.projectId}:commit:${target.base ? `${target.base}..` : ''}${target.hash}`;
    default: {
      const unhandled: never = target;
      throw new Error(
        i18nT('review.invalid_review_tag_2', {
          value0: String(unhandled),
        }),
      );
    }
  }
}

export function parseReviewTabId(tabId: string): ReviewTabTarget | null {
  if (!tabId.startsWith('review:')) return null;
  const payload = tabId.slice('review:'.length);
  for (const { pattern, decode } of decoders) {
    const match = pattern.exec(payload);
    if (match) return decode(match);
  }
  return null;
}

export function reviewedProjectPath(tabId: TabId | null, projectId: string | null): string | null {
  const target = tabId ? parseReviewTabId(tabId) : null;
  if (!target || !isProjectTimelineReview(target) || target.projectId !== projectId) return null;
  return target.kind === 'commit-file' ? (target.file ?? null) : target.path;
}

export function reviewTabTitle(tabId: TabId): string {
  const target = parseReviewTabId(tabId);
  if (!target) return i18nT('review.change_review');
  if (target.kind === 'commit')
    return target.base
      ? `${target.base.slice(0, 8)} → ${target.hash.slice(0, 8)}`
      : target.hash.slice(0, 8);
  const cut = Math.max(target.path.lastIndexOf('/'), target.path.lastIndexOf('\\'));
  return cut >= 0 ? target.path.slice(cut + 1) : target.path;
}

const savedFileTimeOptions: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
};

const operationNames = {
  workspace: 'review.workspace_changes',
  rename: 'review.file_rename',
  move: 'review.file_moved',
  'undo-redo': 'review.undo_redo',
} as const;

export function timelineEntryName({
  name,
  source,
}: Pick<FileTimelineEntry, 'name' | 'source'>): string {
  if (name !== undefined) return name;
  if (source.kind === 'user' && source.operation) return i18nT(operationNames[source.operation]);
  if (source.kind === 'branch') return i18nT(operationNames.workspace);
  if (source.kind === 'revert') return i18nT(operationNames['undo-redo']);
  if (source.kind === 'restore') return i18nT('review.file_restored');
  return i18nT('review.saved_file');
}

export function timelineSnapshotTitle(
  name: string,
  entry: Pick<FileTimelineEntry, 'at' | 'name' | 'source'> | undefined,
): string {
  return entry ? `${name} (${timelineEntryName(entry)} • ${timelineEntryTime(entry.at)})` : name;
}

export function timelineEntryTime(at: string): string {
  return intlDateTimeFormat(savedFileTimeOptions).format(Date.parse(at));
}

export function timelineReviewSides(
  name: string,
  target: Pick<Extract<ReviewTabTarget, { kind: 'version' }>, 'fromEventId' | 'toEventId'>,
  entries: readonly Pick<
    FileTimelineEntry,
    'fromEventId' | 'toEventId' | 'at' | 'status' | 'name' | 'source'
  >[],
) {
  const fromIndex = entries.findIndex((entry) => entry.fromEventId === target.fromEventId);
  const toIndex = entries.findIndex((entry) => entry.toEventId === target.toEventId);
  const from = entries[fromIndex];
  const to = entries[toIndex];
  const previous = from && entries[fromIndex + 1];
  const historical = (label: string, at: string) => `${name} (${label} • ${timelineEntryTime(at)})`;
  const left = from
    ? from.status === 'added'
      ? historical(i18nT('review.before_creation'), from.at)
      : previous
        ? timelineSnapshotTitle(name, previous)
        : historical(i18nT('review.before_saving'), from.at)
    : name;
  const right = to && toIndex !== 0 ? timelineSnapshotTitle(name, to) : name;
  return [left, right] as const;
}
