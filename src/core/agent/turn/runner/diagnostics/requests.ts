import type { AttemptRow } from './metrics';
interface Request {
  number: number;
  summary: boolean;
  started?: number;
  finished?: number;
  attempts: number;
  newest: AttemptRow;
  oldest: AttemptRow;
  errors: number;
  references: number;
  blocked: number;
  bytes: number;
}
function keyOf(row: AttemptRow, order: number) {
  if (!row.identity) return 'legacy:' + String(order);
  return JSON.stringify([row.identity, row.summary, row.api, row.provider, row.model]);
}
function include(group: Request, row: AttemptRow) {
  group.attempts++;
  if (row.startedAt !== undefined) {
    group.started = Math.min(group.started ?? row.startedAt, row.startedAt);
    if (row.durationMs !== undefined) {
      const end = row.startedAt + row.durationMs;
      if (Number.isSafeInteger(end)) group.finished = Math.max(end, group.finished ?? end);
    }
  }
  group.oldest = row;
  if (row.outcome === 'error') group.errors++;
  if (row.dispatch?.transfer?.outcome === 'published')
    group.references += row.dispatch.transfer.images ?? 0;
  if (row.delivery?.violation) group.blocked++;
  group.bytes += row.request?.bytes ?? 0;
}
function groupState(group: Request) {
  const last = group.newest;
  if (last.mediaRetry) return 'pending';
  if (last.outcome === 'aborted' || last.outcome === 'steered') return 'cancelled';
  if (last.outcome === 'error') return 'failed';
  if (last.outcome === 'deferred' || last.outcome === 'pending') return 'pending';
  if (last.outcome === 'length') return 'partial';
  return group.errors ? 'recovered' : 'accepted';
}
function elapsed(group: Request) {
  if (group.started === undefined || group.finished === undefined) return;
  return Math.max(0, group.finished - group.started);
}
export class RequestIndex {
  private groups = new Map<string, Request>();
  private membership = new Map<AttemptRow, Request>();
  private positions = new Map<AttemptRow, number>();
  private legacy = 0;
  private inconsistent = 0;
  constructor(rows: readonly AttemptRow[]) {
    for (const [position, row] of rows.entries()) {
      const key = keyOf(row, position);
      if (!row.identity) this.legacy++;
      const existing = this.groups.get(key);
      const group: Request = existing ?? {
        number: this.groups.size + 1,
        summary: row.summary,
        attempts: 0,
        newest: row,
        oldest: row,
        errors: 0,
        references: 0,
        blocked: 0,
        bytes: 0,
      };
      if (existing && (!row.mediaRetry || row.mediaRetry !== existing.oldest.mediaFallback))
        this.inconsistent++;
      this.groups.set(key, group);
      this.membership.set(row, group);
      this.positions.set(row, group.attempts);
      include(group, row);
    }
  }
  entry(row: AttemptRow) {
    const group = this.membership.get(row);
    if (!group) return;
    const position = group.attempts - (this.positions.get(row) ?? 0);
    return {
      id: group.number,
      attempt: position,
      attempts: group.attempts,
      ...(group.attempts > 1 && {
        outcome: groupState(group),
        elapsedMs: elapsed(group),
        bytes: group.bytes,
      }),
      ...(group.oldest.mediaFallback && { partialHistory: true }),
    };
  }
  summary() {
    let resent = 0;
    let summaries = 0;
    let incomplete = 0;
    let recovered = 0;
    let failed = 0;
    let partial = 0;
    let pending = 0;
    let cancelled = 0;
    let blocked = 0;
    let references = 0;
    let longest = 0;
    for (const group of this.groups.values()) {
      if (group.attempts > 1) resent++;
      if (group.summary) summaries++;
      if (group.oldest.mediaFallback) incomplete++;
      blocked += group.blocked;
      references += group.references;
      longest = Math.max(longest, elapsed(group) ?? 0);
      switch (groupState(group)) {
        case 'recovered':
          recovered++;
          break;
        case 'failed':
          failed++;
          break;
        case 'partial':
          partial++;
          break;
        case 'pending':
          pending++;
          break;
        case 'cancelled':
          cancelled++;
          break;
      }
    }
    return {
      requests: this.groups.size,
      summaries,
      resent,
      recovered,
      failed,
      partial,
      pending,
      cancelled,
      blocked,
      references,
      incomplete,
      inconsistent: this.inconsistent,
      unlinked: this.legacy,
      longestMs: longest,
    };
  }
}
