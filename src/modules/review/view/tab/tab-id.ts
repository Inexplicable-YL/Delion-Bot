import type { TabId } from '../../../../app/module';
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
      oldPath?: string;
      file?: string;
      path: string;
    };

export type ReviewTabTarget =
  | TimelineReviewTarget
  | ProjectTimelineReviewTarget
  | { kind: 'commit'; projectId: string; hash: string }
  | { kind: 'turn'; sessionId: string; turnId: string; path: string }
  | { kind: 'uncommitted'; projectId: string; path: string };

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
  /^([0-9a-f-]{36}):commit-file:([0-9a-f]{40,64}):([^:]*):([^:]*):([\s\S]+)$/;
const COMMIT_PAYLOAD = /^([0-9a-f-]{36}):commit:([0-9a-f]{40,64})$/;

const refId = (ref: ProjectVersionRef | null) =>
  ref === null ? 'current' : ref.kind === 'local' ? `l${ref.eventId}` : `g${ref.hash}`;
const parseRef = (id: string): ProjectVersionRef | null =>
  id === 'current'
    ? null
    : id.startsWith('l')
      ? { kind: 'local', eventId: id.slice(1) }
      : { kind: 'git', hash: id.slice(1) };

function projectReviewTabId(target: ReviewTabTarget): TabId | null {
  switch (target.kind) {
    case 'project-version':
      return `review:${target.projectId}:project-version:${target.fromEventId}:${target.toEventId}:${target.path}`;
    case 'project-snapshot':
      return `review:${target.projectId}:project-snapshot:${target.eventId}:${target.path}`;
    case 'project-comparison':
      return `review:${target.projectId}:project-comparison:${refId(target.from)}:${refId(target.to)}:${target.path}`;
    case 'commit-file':
      return `review:${target.projectId}:commit-file:${target.hash}:${encodeURIComponent(target.oldPath ?? '')}:${encodeURIComponent(target.file ?? '')}:${target.path}`;
    case 'commit':
      return `review:${target.projectId}:commit:${target.hash}`;
    default:
      return null;
  }
}

function parseProjectReview(payload: string): ReviewTabTarget | null {
  const version = PROJECT_VERSION_PAYLOAD.exec(payload);
  if (version)
    return {
      kind: 'project-version',
      projectId: version[1]!,
      fromEventId: version[2]!,
      toEventId: version[3]!,
      path: version[4]!,
    };
  const snapshot = PROJECT_SNAPSHOT_PAYLOAD.exec(payload);
  if (snapshot)
    return {
      kind: 'project-snapshot',
      projectId: snapshot[1]!,
      eventId: snapshot[2]!,
      path: snapshot[3]!,
    };
  const comparison = PROJECT_COMPARISON_PAYLOAD.exec(payload);
  if (comparison)
    return {
      kind: 'project-comparison',
      projectId: comparison[1]!,
      from: parseRef(comparison[2]!)!,
      to: parseRef(comparison[3]!),
      path: comparison[4]!,
    };
  const file = COMMIT_FILE_PAYLOAD.exec(payload);
  if (file)
    return {
      kind: 'commit-file',
      projectId: file[1]!,
      hash: file[2]!,
      ...(file[3] && { oldPath: decodeURIComponent(file[3]) }),
      ...(file[4] && { file: decodeURIComponent(file[4]) }),
      path: file[5]!,
    };
  const commit = COMMIT_PAYLOAD.exec(payload);
  return commit ? { kind: 'commit', projectId: commit[1]!, hash: commit[2]! } : null;
}

export function reviewTabId(target: ReviewTabTarget): TabId {
  const project = projectReviewTabId(target);
  if (project) return project;
  if (target.kind === 'turn') return `review:${target.sessionId}:${target.turnId}:${target.path}`;
  if (target.kind === 'version')
    return `review:${target.sessionId}:version:${target.fromEventId}:${target.toEventId}:${target.path}`;
  if (target.kind === 'snapshot')
    return `review:${target.sessionId}:snapshot:${target.eventId}:${target.path}`;
  if (target.kind === 'comparison')
    return `review:${target.sessionId}:comparison:${target.fromEventId}:${target.toEventId ?? 'current'}:${target.path}`;
  if (target.kind === 'uncommitted') return `review:${target.projectId}:uncommitted:${target.path}`;
  throw new Error('无效的审阅标签');
}

export function parseReviewTabId(tabId: string): ReviewTabTarget | null {
  if (!tabId.startsWith('review:')) return null;
  const payload = tabId.slice('review:'.length);
  const project = parseProjectReview(payload);
  if (project) return project;
  const snapshot = SNAPSHOT_PAYLOAD.exec(payload);
  if (snapshot)
    return { kind: 'snapshot', sessionId: snapshot[1]!, eventId: snapshot[2]!, path: snapshot[3]! };
  const comparison = COMPARISON_PAYLOAD.exec(payload);
  if (comparison)
    return {
      kind: 'comparison',
      sessionId: comparison[1]!,
      fromEventId: comparison[2]!,
      toEventId: comparison[3] === 'current' ? null : comparison[3]!,
      path: comparison[4]!,
    };
  const turn = TURN_PAYLOAD.exec(payload);
  if (turn) return { kind: 'turn', sessionId: turn[1]!, turnId: turn[2]!, path: turn[3]! };
  const version = VERSION_PAYLOAD.exec(payload);
  if (version)
    return {
      kind: 'version',
      sessionId: version[1]!,
      fromEventId: version[2]!,
      toEventId: version[3]!,
      path: version[4]!,
    };
  const uncommitted = UNCOMMITTED_PAYLOAD.exec(payload);
  return uncommitted
    ? { kind: 'uncommitted', projectId: uncommitted[1]!, path: uncommitted[2]! }
    : null;
}

export function reviewedProjectPath(tabId: TabId | null, projectId: string | null): string | null {
  const target = tabId ? parseReviewTabId(tabId) : null;
  if (!target || !isProjectTimelineReview(target) || target.projectId !== projectId) return null;
  return target.kind === 'commit-file' ? (target.file ?? null) : target.path;
}

export function reviewTabTitle(tabId: TabId): string {
  const target = parseReviewTabId(tabId);
  if (!target) return '改动审阅';
  if (target.kind === 'commit') return target.hash.slice(0, 8);
  const cut = Math.max(target.path.lastIndexOf('/'), target.path.lastIndexOf('\\'));
  return cut >= 0 ? target.path.slice(cut + 1) : target.path;
}

const savedFileTime = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const operationNames = {
  workspace: '工作区更改',
  rename: '文件重命名',
  move: '已移动文件',
  'undo-redo': '撤销/重做',
} as const;

export function timelineEntryName({
  name,
  source,
}: Pick<FileTimelineEntry, 'name' | 'source'>): string {
  if (name !== undefined) return name;
  if (source.kind === 'user' && source.operation) return operationNames[source.operation];
  if (source.kind === 'branch') return operationNames.workspace;
  if (source.kind === 'revert') return operationNames['undo-redo'];
  if (source.kind === 'restore') return '已还原文件';
  return '已保存文件';
}

export function timelineSnapshotTitle(
  name: string,
  entry: Pick<FileTimelineEntry, 'at' | 'name' | 'source'> | undefined,
): string {
  return entry ? `${name} (${timelineEntryName(entry)} • ${timelineEntryTime(entry.at)})` : name;
}

export function timelineEntryTime(at: string): string {
  return savedFileTime.format(Date.parse(at));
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
      ? historical('创建前', from.at)
      : previous
        ? timelineSnapshotTitle(name, previous)
        : historical('保存前', from.at)
    : name;
  const right = to && toIndex !== 0 ? timelineSnapshotTitle(name, to) : name;
  return [left, right] as const;
}
