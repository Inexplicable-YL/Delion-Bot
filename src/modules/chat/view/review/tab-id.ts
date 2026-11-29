import type { TabId } from '../../../../app/module';
import type { FileChangeSummary } from '../../../../core/protocol/agent';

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

export type ReviewTabTarget =
  | TimelineReviewTarget
  | { kind: 'turn'; sessionId: string; turnId: string; path: string }
  | { kind: 'uncommitted'; projectId: string; path: string };

export function isTimelineReview(target: ReviewTabTarget | null): target is TimelineReviewTarget {
  return target !== null && target.kind !== 'turn' && target.kind !== 'uncommitted';
}

const TURN_PAYLOAD = /^([0-9a-f-]{36}):([0-9a-f-]{36}):([\s\S]+)$/;
const VERSION_PAYLOAD = /^([0-9a-f-]{36}):version:([0-9a-f]{40}):([0-9a-f]{40}):([\s\S]+)$/;
const SNAPSHOT_PAYLOAD = /^([0-9a-f-]{36}):snapshot:([0-9a-f]{40}):([\s\S]+)$/;
const COMPARISON_PAYLOAD =
  /^([0-9a-f-]{36}):comparison:([0-9a-f]{40}):([0-9a-f]{40}|current):([\s\S]+)$/;
const UNCOMMITTED_PAYLOAD = /^([0-9a-f-]{36}):uncommitted:([\s\S]+)$/;

export function reviewTabId(target: ReviewTabTarget): TabId {
  if (target.kind === 'turn') return `review:${target.sessionId}:${target.turnId}:${target.path}`;
  if (target.kind === 'version')
    return `review:${target.sessionId}:version:${target.fromEventId}:${target.toEventId}:${target.path}`;
  if (target.kind === 'snapshot')
    return `review:${target.sessionId}:snapshot:${target.eventId}:${target.path}`;
  if (target.kind === 'comparison')
    return `review:${target.sessionId}:comparison:${target.fromEventId}:${target.toEventId ?? 'current'}:${target.path}`;
  return `review:${target.projectId}:uncommitted:${target.path}`;
}

export function parseReviewTabId(tabId: string): ReviewTabTarget | null {
  if (!tabId.startsWith('review:')) return null;
  const payload = tabId.slice('review:'.length);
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

export function reviewTabTitle(tabId: TabId): string {
  const target = parseReviewTabId(tabId);
  if (!target) return '改动审阅';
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

export function timelineEntryName(entry: { name?: string; source: { kind: string } }): string {
  return entry.name ?? (entry.source.kind === 'agent' ? '已保存文件（Agent）' : '已保存文件');
}

export function timelineSnapshotTitle(
  name: string,
  entry: { at: string; name?: string; source: { kind: string } } | undefined,
): string {
  return entry
    ? `${name} (${timelineEntryName(entry)} • ${savedFileTime.format(Date.parse(entry.at))})`
    : name;
}

export function timelineReviewSides(
  name: string,
  target: Pick<Extract<ReviewTabTarget, { kind: 'version' }>, 'fromEventId' | 'toEventId'>,
  entries: readonly {
    fromEventId: string;
    toEventId: string;
    at: string;
    status: FileChangeSummary['status'];
  }[],
) {
  const fromIndex = entries.findIndex((entry) => entry.fromEventId === target.fromEventId);
  const toIndex = entries.findIndex((entry) => entry.toEventId === target.toEventId);
  const from = entries[fromIndex];
  const to = entries[toIndex];
  const previous = from && entries[fromIndex + 1];
  const historical = (label: string, at: string) =>
    `${name} (${label} • ${savedFileTime.format(Date.parse(at))})`;
  const left = from
    ? historical(
        from.status === 'added' ? '创建前' : previous ? '已保存文件' : '保存前',
        from.status === 'added' ? from.at : (previous?.at ?? from.at),
      )
    : name;
  const right =
    to && toIndex !== 0
      ? historical(to.status === 'deleted' ? '已删除' : '已保存文件', to.at)
      : name;
  return [left, right] as const;
}
