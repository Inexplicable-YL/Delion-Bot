import { createHash, randomUUID } from 'node:crypto';
import { row } from '../../../core/agent/session/store';
import {
  emit,
  hostPorts,
  type Approval,
  type ApprovalGrant,
  type ApprovalRequest,
} from '../../../core/ports';
import { systemNotifyToast } from '../../notifications';
import { chatContract, type PermissionDecision, type PermissionRequest } from '../contract';

type Decision = { decision: PermissionDecision; note?: string };
type Resolution = Decision | { decision: 'grant'; note?: never };
type GrantTarget = { scope: 'session' | 'project'; id: string };

const pending = new Map<
  string,
  {
    sessionId: string;
    request: PermissionRequest;
    grant?: ApprovalGrant & { target: GrantTarget };
    decide: (decision: Resolution) => boolean;
  }
>();
const sessionGrants = new Map<string, Map<string, string>>();
const projectGrantsKey = (projectId: string) => `project-permission-grants:${projectId}`;

export interface PermissionGrantView {
  scope: 'session' | 'project';
  key: string;
  label: string;
}

function projectGrantStore(projectId: string): Map<string, string> {
  const stored = hostPorts()
    .database()
    .prepare('SELECT value FROM workspace_settings WHERE key=?')
    .get(projectGrantsKey(projectId)) as { value: string } | undefined;
  if (!stored) return new Map();
  try {
    return new Map(Object.entries(JSON.parse(stored.value) as Record<string, string>));
  } catch {
    return new Map();
  }
}

function grantedGrants({ scope, id }: GrantTarget): Map<string, string> {
  if (scope === 'session') return sessionGrants.get(id) ?? new Map();
  return projectGrantStore(id);
}

function saveGrant(target: GrantTarget, entries: readonly (readonly [string, string])[]) {
  const granted = grantedGrants(target);
  for (const [key, label] of entries) granted.set(key, label);
  if (target.scope === 'session') sessionGrants.set(target.id, granted);
  else
    hostPorts()
      .database()
      .prepare('INSERT OR REPLACE INTO workspace_settings VALUES (?, ?)')
      .run(projectGrantsKey(target.id), JSON.stringify(Object.fromEntries(granted)));
}

function covers(target: GrantTarget, grant: ApprovalGrant): boolean {
  const granted = grantedGrants(target);
  return (
    grant.keys.every((key) => granted.has(key)) ||
    (grant.directory !== undefined && granted.has(grant.directory.key))
  );
}

export function permissionGrants(sessionId: string): PermissionGrantView[] {
  const session = row(sessionId);
  const sessionStore = sessionGrants.get(sessionId);
  const projectStore = session.project_id ? projectGrantStore(session.project_id) : undefined;
  return [
    ...[...(sessionStore ?? [])].map(([key, label]) => ({
      scope: 'session' as const,
      key,
      label,
    })),
    ...[...(projectStore ?? [])].map(([key, label]) => ({
      scope: 'project' as const,
      key,
      label,
    })),
  ];
}

export function revokePermissionGrant(input: {
  sessionId: string;
  scope: 'session' | 'project';
  key: string;
}): boolean {
  const session = row(input.sessionId);
  if (input.scope === 'session') {
    const granted = sessionGrants.get(input.sessionId);
    if (!granted?.delete(input.key)) return false;
    if (granted.size === 0) sessionGrants.delete(input.sessionId);
    return true;
  }
  if (!session.project_id) return false;
  const granted = projectGrantStore(session.project_id);
  if (!granted.delete(input.key)) return false;
  hostPorts()
    .database()
    .prepare('INSERT OR REPLACE INTO workspace_settings VALUES (?, ?)')
    .run(projectGrantsKey(session.project_id), JSON.stringify(Object.fromEntries(granted)));
  return true;
}

export function permissionRequests(sessionId: string): PermissionRequest[] {
  return [...pending.values()]
    .filter((entry) => entry.sessionId === sessionId)
    .map(({ request }) => request);
}

export function decidePermissionRequest(input: { sessionId: string; id: string } & Decision) {
  const entry = pending.get(input.id);
  if (!entry || entry.sessionId !== input.sessionId) return false;
  if (!entry.decide(input)) return false;
  if ((input.decision !== 'always' && input.decision !== 'directory') || !entry.grant) return true;
  const { target } = entry.grant;
  for (const other of [...pending.values()])
    if (
      other.grant?.target.scope === target.scope &&
      other.grant.target.id === target.id &&
      covers(target, other.grant)
    )
      other.decide({ decision: 'grant' });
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
  const target: GrantTarget | undefined =
    grant &&
    (projectId ? { scope: 'project', id: projectId } : { scope: 'session', id: sessionId });
  const id = randomUUID();
  const db = hostPorts().database();
  const record = (decision: PermissionDecision | 'cancelled', keys = grant?.keys ?? []) =>
    db
      .prepare(
        `INSERT INTO permission_decisions
        (request_id, session_id, project_id, capability, title, decision, scope, grant_fingerprints, decided_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        sessionId,
        projectId,
        capability,
        request.title,
        decision,
        target?.scope ?? 'once',
        JSON.stringify(keys.map((key) => createHash('sha256').update(key).digest('hex'))),
        new Date().toISOString(),
      );
  if (signal.aborted) {
    record('cancelled');
    return Promise.resolve({ approved: false, reason: 'cancelled' });
  }
  if (grant && target && covers(target, grant)) return Promise.resolve({ approved: true });
  const waiting = permissionRequests(sessionId).length > 0;
  return new Promise((resolve) => {
    const notify = () =>
      emit(chatContract, 'permissionRequestsChanged', {
        sessionId,
        requests: permissionRequests(sessionId),
      });
    const abort = () => decide({ decision: 'deny' });
    const decide = (resolution: Resolution) => {
      const { decision, note } = resolution;
      const outcome = signal.aborted ? 'cancelled' : decision;
      const saved =
        outcome === 'always' && grant
          ? grant.keys.map((key) => [key, grant.label] as const)
          : outcome === 'directory' && grant?.directory
            ? [[grant.directory.key, grant.directory.label] as const]
            : undefined;
      if ((outcome === 'always' || outcome === 'directory') && !saved) return false;
      const savedKeys = saved?.map(([key]) => key);
      pending.delete(id);
      signal.removeEventListener('abort', abort);
      const denied =
        outcome === 'deny' || outcome === 'cancelled'
          ? {
              approved: false as const,
              reason: outcome === 'cancelled' ? ('cancelled' as const) : ('rejected' as const),
              ...(note && { note }),
            }
          : { approved: true as const };
      try {
        if (outcome === 'grant') {
          resolve(denied);
          return true;
        }
        if (saved && target?.scope === 'project') {
          db.transaction(() => {
            record(outcome, savedKeys);
            saveGrant(target, saved);
          })();
        } else {
          record(outcome, savedKeys);
          if (saved && target) saveGrant(target, saved);
        }
      } catch (error) {
        console.error('记录权限决定失败', error);
      } finally {
        notify();
      }
      resolve(denied);
      return true;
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
    systemNotifyToast('需要你的审批', `${session.title} · ${request.title}`, () =>
      emit(chatContract, 'permissionRequestOpened', {
        sessionId,
        projectId: session.project_id,
      }),
    );
  });
}
