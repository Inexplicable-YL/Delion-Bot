import { channel } from 'node:diagnostics_channel';
import { isDeepStrictEqual } from 'node:util';
import type { AuditEntry, HookPermissionEffect } from '../../protocol/hook-audit';
import type { HookDecision } from './events';
import { auditEntries, saveAudit } from './audit';

const permissions = channel('nisyro.hook.permission');
const knownFields = new Set([
  'path',
  'command',
  'background',
  'timeout',
  'content',
  'oldText',
  'newText',
  'edits',
  'url',
  'prompt',
  'query',
  'model',
  'readOnly',
  'sandbox_permissions',
  'justification',
  'taskId',
  'description',
  'limit',
  'offset',
  'pattern',
]);

export function changedArguments(before: Record<string, unknown>, after: Record<string, unknown>) {
  const changes = new Set<string>();
  for (const field of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (isDeepStrictEqual(before[field], after[field])) continue;
    changes.add(knownFields.has(field) ? field : 'other');
  }
  return [...changes];
}

export function markDiscarded(runs: AuditEntry[], decision: HookDecision, ask: boolean) {
  const discarded = !!(decision.block || decision.halt || decision.defer);
  let input = false;
  let result = false;
  for (const run of runs.toReversed()) {
    const trace = run.trace;
    if (!trace) continue;
    if (
      trace.effects.includes('allow') &&
      (discarded || ask || trace.id !== decision.authorization?.runId)
    )
      trace.decisionChanged = true;
    if (trace.effects.includes('input')) {
      if (input || discarded) trace.decisionChanged = true;
      input = true;
    }
    if (trace.effects.includes('result')) {
      if (result || discarded) trace.decisionChanged = true;
      result = true;
    }
  }
}

interface PermissionContributors {
  selected?: string;
  superseded: string[];
}

const contributors = new WeakMap<HookDecision, PermissionContributors>();

export function linkPermissionRuns(decision: HookDecision, runs: AuditEntry[]) {
  const involved = runs.flatMap(({ trace }) => (trace ? [trace] : []));
  const selected = decision.block
    ? (involved.find(
        (trace) => trace.effects.includes('block') || trace.effects.includes('halt'),
      ) ?? involved.find((trace) => trace.effects.includes('defer')))
    : decision.ask
      ? involved.find((trace) => trace.effects.includes('ask'))
      : decision.input
        ? involved.findLast((trace) => trace.effects.includes('input'))
        : involved.find((trace) => trace.id === decision.authorization?.runId);
  const superseded = involved
    .filter((trace) => trace.decisionChanged && trace.id !== selected?.id)
    .map((trace) => trace.id);
  if (selected || superseded.length)
    contributors.set(decision, { selected: selected?.id, superseded });
}

interface Context {
  sessionId: string;
  turnId?: string;
  toolUseId?: string;
  kind: HookPermissionEffect['kind'];
  preflight?: string;
}

export class PermissionAudit {
  private request?: string;
  private updates = 0;
  private superseded: string[] = [];
  constructor(private readonly context: Context) {}

  observe(decision: HookDecision) {
    const participants = contributors.get(decision);
    this.request = participants?.selected ?? decision.authorization?.runId;
    this.superseded = participants?.superseded ?? [];
    this.updates =
      decision.permissionChanges?.reduce((count, item) => count + item.changes.length, 0) ?? 0;
  }

  finish(outcome: HookPermissionEffect['outcome'], source: HookPermissionEffect['source']) {
    const { preflight, kind, sessionId, turnId, toolUseId } = this.context;
    const request = this.request;
    const updated = outcome === 'granted' && source === 'request' ? this.updates : 0;
    if (permissions.hasSubscribers)
      permissions.publish({
        sessionId,
        turnId,
        toolUseId,
        kind,
        preflight,
        request,
        source,
        outcome,
        updated,
      });
    if (!preflight && !request && !this.superseded.length) return;
    const active = source === 'preflight' ? preflight : (request ?? preflight);
    const related = new Set(this.superseded);
    if (preflight) related.add(preflight);
    if (request) related.add(request);
    const runs = auditEntries();
    let changed = false;
    for (const run of runs) {
      const trace = run.trace;
      if (!trace || run.sessionId !== sessionId) continue;
      if (!related.has(trace.id)) continue;
      const primary = trace.id === active;
      if (trace.permission?.outcome === 'granted') continue;
      trace.permission = {
        kind,
        source,
        outcome: primary ? outcome : 'superseded',
        updated: primary ? updated : 0,
        relatedRun: primary ? (trace.id === request ? preflight : request) : active,
      };
      changed = true;
    }
    if (changed) saveAudit(runs);
  }
}
