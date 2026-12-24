import { createHash, randomUUID } from 'node:crypto';
import {
  grantTarget,
  hasGrant,
  saveGrant,
  type GrantTarget,
} from '../../../core/agent/permissions/grants';
export { permissionGrants, revokePermissionGrant } from '../../../core/agent/permissions/grants';
import { row } from '../../../core/agent/session/store';
import { currentToolCall } from '../../../core/agent/tools/tool-audit';
import { auditWriter } from '../../../core/data/diagnostics/audit-writer';
import { reportWriteFailure } from '../../../core/data/diagnostics/health';
import {
  emit,
  hostPorts,
  type Approval,
  type ApprovalGrant,
  type ApprovalRequest,
} from '../../../core/ports';
import {
  chatContract,
  type PermissionActivity,
  type PermissionDecision,
  type PermissionRequest,
} from '../contract';
import { notifySession, settleSessionNotice } from './session-notices';

type Decision = { decision: PermissionDecision; note?: string };
type Resolution = Decision | { decision: 'grant'; note?: never };
const pending = new Map<
  string,
  {
    sessionId: string;
    request: PermissionRequest;
    grant?: ApprovalGrant & { target: GrantTarget };
    decide: (decision: Resolution) => false | 'settled' | GrantTarget;
  }
>();
const approvalNotices = new Map<string, string>();
export function permissionRequests(sessionId: string): PermissionRequest[] {
  return [...pending.values()]
    .filter((entry) => entry.sessionId === sessionId)
    .map(({ request }) => request);
}

export function decidePermissionRequest(input: { sessionId: string; id: string } & Decision) {
  const entry = pending.get(input.id);
  if (!entry || entry.sessionId !== input.sessionId) return false;
  const result = entry.decide(input);
  if (!result || result === 'settled') return Boolean(result);
  for (const other of pending.values()) {
    if (!other.grant) continue;
    const sameScope =
      result.scope === 'session'
        ? other.sessionId === result.id
        : other.grant.target.scope === 'project' && other.grant.target.id === result.id;
    if (sameScope && hasGrant(row(other.sessionId), other.grant))
      other.decide({ decision: 'grant' });
  }
  return true;
}

export function requestChatPermission(
  sessionId: string,
  input: Omit<PermissionRequest, 'id' | 'grant'> & {
    capability: ApprovalRequest['kind'];
    grant?: ApprovalGrant;
  },
  signal: AbortSignal,
): Promise<Approval> {
  const { capability, grant, ...request } = input;
  const session = row(sessionId);
  const projectId = session.project_id;
  const target = grant && grantTarget(session);
  const id = randomUUID();
  const db = hostPorts().database();
  const call = currentToolCall();
  const correlation = { sessionId, ...(call?.turnId && { turnId: call.turnId }) };
  const insertDecision = `INSERT INTO permission_decisions
    (request_id, session_id, project_id, capability, title, decision, scope, grant_fingerprints,
      decided_at, turn_id, tool_call_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
  const decisionRow = (decision: PermissionDecision | 'cancelled', keys = grant?.keys ?? []) => [
    id,
    sessionId,
    projectId,
    capability,
    request.title,
    decision,
    decision === 'session' ? 'session' : (target?.scope ?? 'once'),
    JSON.stringify(keys.map((key) => createHash('sha256').update(key).digest('hex'))),
    new Date().toISOString(),
    call?.turnId ?? null,
    call?.toolCallId ?? null,
  ];
  const recordApproved = (decision: PermissionDecision, keys?: string[]) =>
    db.prepare(insertDecision).run(...decisionRow(decision, keys));
  const recordRefused = (decision: 'deny' | 'cancelled') =>
    auditWriter.write({
      area: 'permission_decisions',
      database: () => hostPorts().database(),
      correlation,
      sql: insertDecision,
      params: decisionRow(decision),
    });
  if (signal.aborted) {
    recordRefused('cancelled');
    return Promise.resolve({ approved: false, reason: 'cancelled' });
  }
  if (grant && hasGrant(session, grant)) return Promise.resolve({ approved: true });
  const waiting = permissionRequests(sessionId).length > 0;
  return new Promise((resolve) => {
    const notify = () =>
      emit(chatContract, 'permissionRequestsChanged', {
        sessionId,
        requests: permissionRequests(sessionId),
      });
    const abort = () => decide({ decision: 'deny' });
    const decide = (resolution: Resolution): false | 'settled' | GrantTarget => {
      const { decision, note } = resolution;
      const outcome = signal.aborted ? 'cancelled' : decision;
      if (outcome === 'session' && target?.scope !== 'project') return false;
      const destination: GrantTarget | undefined =
        outcome === 'session' ? { scope: 'session', id: sessionId } : target;
      const saved =
        (outcome === 'always' || outcome === 'session') && grant
          ? grant.keys.map((key) => [key, grant.label] as const)
          : outcome === 'directory' && grant?.directory
            ? [[grant.directory.key, grant.directory.label] as const]
            : undefined;
      if ((outcome === 'always' || outcome === 'directory') && !saved) return false;
      pending.delete(id);
      signal.removeEventListener('abort', abort);
      const notice = approvalNotices.get(sessionId);
      if (notice && permissionRequests(sessionId).length === 0) {
        approvalNotices.delete(sessionId);
        settleSessionNotice(notice);
      }
      let approval: Approval =
        outcome === 'deny' || outcome === 'cancelled'
          ? {
              approved: false,
              reason: outcome === 'cancelled' ? 'cancelled' : 'rejected',
              ...(note && { note }),
            }
          : { approved: true };
      try {
        if (outcome === 'deny' || outcome === 'cancelled') recordRefused(outcome);
        else if (outcome !== 'grant') {
          const savedKeys = saved?.map(([key]) => key);
          if (saved && destination?.scope === 'project') {
            db.transaction(() => {
              recordApproved(outcome, savedKeys);
              saveGrant(destination, saved);
            })();
          } else {
            recordApproved(outcome, savedKeys);
            if (saved && destination) saveGrant(destination, saved);
          }
        }
      } catch (error) {
        reportWriteFailure('permission_decisions', error, correlation);
        if (approval.approved) approval = { approved: false, reason: 'unavailable' };
      }
      resolve(approval);
      notify();
      return approval.approved && saved && destination ? destination : 'settled';
    };
    pending.set(id, {
      sessionId,
      request: {
        id,
        ...request,
        ...(grant &&
          target && {
            grant: {
              label: grant.label,
              scope: target.scope,
              ...(grant.directory && { directoryLabel: grant.directory.label }),
            },
          }),
      },
      ...(grant && target && { grant: { ...grant, target } }),
      decide,
    });
    signal.addEventListener('abort', abort, { once: true });
    notify();
    if (waiting) return;
    approvalNotices.set(
      sessionId,
      notifySession(sessionId, 'chat.need_your_approval', `${session.title} · ${request.title}`),
    );
  });
}

export function permissionActivity(sessionId: string) {
  return hostPorts()
    .database()
    .prepare(
      `SELECT rowid AS id, tool_name AS tool, started_at AS at,
        CASE error_code
          WHEN 'SANDBOX_DENIED' THEN 'sandbox'
          WHEN 'SANDBOX_UNAVAILABLE' THEN 'unavailable'
          WHEN 'PERMISSION_CHANGED' THEN 'changed'
          ELSE permission
        END AS source
      FROM tool_audit
      WHERE session_id = ? AND (
        permission IN ('model', 'grant', 'approved', 'denied', 'blocked', 'cancelled', 'unavailable')
        OR error_code IN ('SANDBOX_DENIED', 'SANDBOX_UNAVAILABLE', 'PERMISSION_CHANGED')
      )
      ORDER BY started_at DESC, rowid DESC LIMIT 50`,
    )
    .all(sessionId) as PermissionActivity[];
}
