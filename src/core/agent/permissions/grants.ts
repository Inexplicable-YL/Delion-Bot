import { hostPorts, type ApprovalGrant } from '../../ports';
import { row, type SessionRow } from '../session/store';

export type GrantTarget = { scope: 'session' | 'project'; id: string };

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
    const value: unknown = JSON.parse(stored.value);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return new Map();
    const entries = new Map<string, string>();
    for (const [key, label] of Object.entries(value))
      if (key && typeof label === 'string' && label) entries.set(key, label);
    return entries;
  } catch {
    return new Map();
  }
}

export function grantTarget(session: Pick<SessionRow, 'id' | 'project_id'>): GrantTarget {
  return session.project_id
    ? { scope: 'project', id: session.project_id }
    : { scope: 'session', id: session.id };
}

export function clearSessionGrants(sessionId: string) {
  sessionGrants.delete(sessionId);
}

export function hasGrant(session: Pick<SessionRow, 'id' | 'project_id'>, grant: ApprovalGrant) {
  const temporary = sessionGrants.get(session.id);
  if (temporary && grantCoversRequest(temporary, grant)) return true;
  return Boolean(
    session.project_id &&
    grantCoversRequest(projectGrantStore(session.project_id), grant, temporary),
  );
}

function savedGrants({ scope, id }: GrantTarget): Map<string, string> {
  if (scope === 'session') return sessionGrants.get(id) ?? new Map();
  return projectGrantStore(id);
}

export function saveGrant(target: GrantTarget, entries: readonly (readonly [string, string])[]) {
  const granted = savedGrants(target);
  for (const [key, label] of entries) granted.set(key, label);
  if (target.scope === 'session') sessionGrants.set(target.id, granted);
  else
    hostPorts()
      .database()
      .prepare('INSERT OR REPLACE INTO workspace_settings VALUES (?, ?)')
      .run(projectGrantsKey(target.id), JSON.stringify(Object.fromEntries(granted)));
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

export function grantCoversRequest(
  saved: ReadonlyMap<string, string>,
  grant: ApprovalGrant,
  temporary?: ReadonlyMap<string, string>,
) {
  const covers = (key: string) => saved.has(key) || temporary?.has(key) === true;
  return (
    (grant.keys.length > 0 && grant.keys.every(covers)) ||
    (grant.componentKeys !== undefined &&
      grant.componentKeys.length > 0 &&
      grant.componentKeys.every(covers)) ||
    (grant.directory !== undefined && covers(grant.directory.key))
  );
}
