import { t as i18nT } from '../../../core/protocol/i18n';
import type { PermissionGap, SiteProvider } from '../contract';
import { readCloudflareError } from './adapters/cloudflare';
import { edgeoneGateways, readEdgeOneError } from './adapters/edgeone';
import { readNetlifyError } from './adapters/netlify';
import { readVercelError } from './adapters/vercel';
import type { Credential } from './credentials';
import { DeployError, type DeployFailure } from './errors';
import { json, type ErrorReader } from './http';

type Reply<T> = { ok: true; value: T } | { ok: false; failure: DeployFailure | null };

async function request<T>(
  provider: SiteProvider,
  url: string,
  init: RequestInit,
  readError: ErrorReader,
  signal: AbortSignal,
): Promise<Reply<T>> {
  try {
    const value = await json<T>(
      { provider, stage: 'permissions', signal, timeoutMs: 15_000 },
      url,
      init,
      readError,
    );
    return { ok: true, value };
  } catch (error) {
    return { ok: false, failure: error instanceof DeployError ? error.failure : null };
  }
}

const refused = (reply: Reply<unknown>) =>
  !reply.ok && (reply.failure?.status === 401 || reply.failure?.status === 403);

export const permissionNames = {
  get cloudflareScripts() {
    return i18nT('deploy.workers_script_edit');
  },
  get cloudflareZones() {
    return i18nT('deploy.area_read');
  },
  get cloudflareRoutes() {
    return i18nT('deploy.workers_routing_edit');
  },
  get netlifyOwner() {
    return i18nT('deploy.team_owner_role');
  },
  get vercelScope() {
    return i18nT('deploy.scope_full_account_or');
  },
  get vercelRole() {
    return i18nT('deploy.team_owner_or_member');
  },
  vercelCreateProject: 'Create Project',
  vercelProduction: 'Full Production Deployment',
  vercelProtection: 'Deployment Protection',
  get edgeoneSubAccount() {
    return i18nT('deploy.sub_account_authorization');
  },
} as const;

const required = 'deploy.required';

const cloudflareScripts: PermissionGap = {
  name: permissionNames.cloudflareScripts,
  need: required,
  why: 'deploy.it_is_used_to',
  required: true,
};

const cloudflareZones: PermissionGap = {
  name: permissionNames.cloudflareZones,
  need: 'deploy.when_binding_a_domain',
  why: 'deploy.when_binding_a_custom',
  required: false,
};

const cloudflareRoutes: PermissionGap = {
  name: permissionNames.cloudflareRoutes,
  need: 'deploy.when_binding_a_domain',
  why: 'deploy.used_to_bind_and',
  required: false,
};

const cloudflareRoutesUnchecked: PermissionGap = {
  ...cloudflareRoutes,
  why: 'deploy.used_to_bind_and_2',
};

const netlifyOwner: PermissionGap = {
  name: permissionNames.netlifyOwner,
  need: 'deploy.when_deleting',
  why: 'deploy.used_to_delete_a',
  required: false,
};

const vercelScope: PermissionGap = {
  name: permissionNames.vercelScope,
  need: required,
  why: 'deploy.this_token_is_only',
  required: true,
};

const vercelTeam: PermissionGap = {
  name: permissionNames.vercelScope,
  need: required,
  why: 'deploy.this_token_cannot_open',
  required: true,
};

const vercelProtected = (setting: string): PermissionGap => ({
  name: permissionNames.vercelProtection,
  need: i18nT('deploy.when_publicly_accessible'),
  why: i18nT('deploy.the_team_selects_all', { value0: setting }),
  required: false,
});

const vercelRole = (role: string): PermissionGap => ({
  name: permissionNames.vercelRole,
  need: required,
  why: i18nT('deploy.you_are_in_this', { value0: role }),
  required: true,
});

const vercelGrants: Record<string, (role: string) => PermissionGap> = {
  CreateProject: (role) => ({
    name: permissionNames.vercelCreateProject,
    need: required,
    why: i18nT('deploy.used_when_creating_new', { value0: role }),
    required: true,
  }),
  FullProductionDeployment: (role) => ({
    name: permissionNames.vercelProduction,
    need: required,
    why: i18nT('deploy.used_when_publishing_to', { value0: role }),
    required: true,
  }),
};

const edgeoneCam: PermissionGap = {
  name: permissionNames.edgeoneSubAccount,
  need: required,
  why: 'deploy.the_sub_account_to',
  required: true,
};

const cloudflareApi = 'https://api.cloudflare.com/client/v4';

interface CloudflareEnvelope<T> {
  success?: boolean;
  result?: T;
}

async function cloudflareGaps(
  { apiToken, accountId }: Credential<'cloudflare'>,
  signal: AbortSignal,
): Promise<PermissionGap[]> {
  const get = async <T>(path: string): Promise<Reply<T | undefined>> => {
    const reply = await request<CloudflareEnvelope<T> | null>(
      'cloudflare',
      `${cloudflareApi}${path}`,
      { headers: { Authorization: `Bearer ${apiToken}` } },
      readCloudflareError,
      signal,
    );
    if (!reply.ok) return reply;
    return reply.value?.success
      ? { ok: true, value: reply.value.result }
      : { ok: false, failure: null };
  };
  const account = `/accounts/${encodeURIComponent(accountId)}`;
  const tokens = await Promise.all([
    get<{ status?: string }>('/user/tokens/verify'),
    get<{ status?: string }>(`${account}/tokens/verify`),
  ]);
  if (!tokens.some((reply) => reply.ok && reply.value?.status === 'active')) return [];
  const zoneQuery = new URLSearchParams({ 'account.id': accountId, per_page: '5' });
  const [scripts, zones] = await Promise.all([
    get(`${account}/workers/subdomain`),
    get<{ id: string }[]>(`/zones?${zoneQuery.toString()}`),
  ]);
  const gaps: PermissionGap[] = [];
  if (refused(scripts)) gaps.push(cloudflareScripts);
  if (refused(zones)) gaps.push(cloudflareZones, cloudflareRoutesUnchecked);
  const zone = zones.ok ? zones.value?.[0] : undefined;
  if (zone && refused(await get(`/zones/${encodeURIComponent(zone.id)}/workers/routes`)))
    gaps.push(cloudflareRoutes);
  return gaps;
}

const netlifyApi = 'https://api.netlify.com/api/v1';

async function netlifyGaps(
  { token }: Credential<'netlify'>,
  signal: AbortSignal,
): Promise<PermissionGap[]> {
  const get = <T>(path: string) =>
    request<T>(
      'netlify',
      `${netlifyApi}${path}`,
      { headers: { Authorization: `Bearer ${token}`, 'User-Agent': 'Nisyro' } },
      readNetlifyError,
      signal,
    );
  const user = await get<{ id?: string } | null>('/user');
  const id = user.ok ? user.value?.id : undefined;
  if (!id) return [];
  const teams = await get<{ owner_ids?: string[] }[] | null>('/accounts');
  if (!teams.ok || !Array.isArray(teams.value) || !teams.value.length) return [];
  const owner = teams.value.map((team) =>
    Array.isArray(team.owner_ids) ? team.owner_ids.includes(id) : null,
  );
  return owner.every((owns) => owns === false) ? [netlifyOwner] : [];
}

const vercelApi = 'https://api.vercel.com';
const invalidToken = 'invalid_token';

const readVercelRefusal: ErrorReader = (body, text) => {
  const read = readVercelError(body, text);
  const invalid = (body as { error?: { invalidToken?: boolean } } | null)?.error?.invalidToken;
  return invalid ? { ...read, code: invalidToken } : read;
};

interface VercelTeam {
  membership?: { role?: string; teamPermissions?: string[] };
  defaultDeploymentProtection?: {
    ssoProtection?: { deploymentType?: string } | null;
    passwordProtection?: { deploymentType?: string } | null;
  } | null;
}

const vercelRoleNames: Record<string, string> = {
  DEVELOPER: 'Developer',
  CONTRIBUTOR: 'Contributor',
  BILLING: 'Billing',
  SECURITY: 'Security',
  VIEWER: 'Viewer',
  VIEWER_FOR_PLUS: 'Viewer',
};

const vercelViewOnly = new Set(['BILLING', 'SECURITY', 'VIEWER', 'VIEWER_FOR_PLUS']);

const vercelNeededGrants: Record<string, string[]> = {
  DEVELOPER: ['CreateProject', 'FullProductionDeployment'],
  CONTRIBUTOR: ['CreateProject'],
};

function vercelTeamGaps(team: VercelTeam | null | undefined): PermissionGap[] {
  const role = team?.membership?.role ?? '';
  const roleName = vercelRoleNames[role] ?? role;
  const granted = new Set(team?.membership?.teamPermissions ?? []);
  const gaps = vercelViewOnly.has(role)
    ? [vercelRole(roleName)]
    : (vercelNeededGrants[role] ?? [])
        .filter((grant) => !granted.has(grant))
        .map((grant) => vercelGrants[grant]!(roleName));
  const defaults = team?.defaultDeploymentProtection;
  const settings = [
    defaults?.ssoProtection?.deploymentType === 'all' && 'Vercel Authentication',
    defaults?.passwordProtection?.deploymentType === 'all' && 'Password Protection',
  ].filter(Boolean);
  return settings.length ? [...gaps, vercelProtected(settings.join(i18nT('deploy.and')))] : gaps;
}

async function vercelGaps(
  { token, teamId }: Credential<'vercel'>,
  signal: AbortSignal,
): Promise<PermissionGap[]> {
  const get = <T>(path: string) =>
    request<T>(
      'vercel',
      `${vercelApi}${path}`,
      { headers: { Authorization: `Bearer ${token}` } },
      readVercelRefusal,
      signal,
    );
  const user = await get<{ user?: { defaultTeamId?: string | null } } | null>('/v2/user');
  if (!user.ok)
    return user.failure?.status === 403 && user.failure.code !== invalidToken ? [vercelScope] : [];
  const current = await get<{
    token?: { scopes?: { type?: string; teamId?: string }[] };
  } | null>('/v5/user/tokens/current');
  const scopes = current.ok ? (current.value?.token?.scopes ?? []) : [];
  const teamScopes = scopes.flatMap((scope) =>
    scope.type === 'team' && scope.teamId ? [scope.teamId] : [],
  );
  const target =
    teamId ??
    (scopes.some((scope) => scope.type === 'user')
      ? user.value?.user?.defaultTeamId
      : teamScopes.length === 1
        ? teamScopes[0]
        : undefined);
  if (!target) return [];
  const team = await get<VercelTeam | null>(`/v2/teams/${encodeURIComponent(target)}`);
  if (team.ok) return vercelTeamGaps(team.value);
  const unreachable = team.failure?.status === 403 || team.failure?.status === 404;
  return teamId && unreachable ? [vercelTeam] : [];
}

interface EdgeOneEnvelope {
  Code?: number;
  Data?: { Response?: { Error?: { Code?: string } } };
}

const edgeoneProviders = { global: 'edgeone', china: 'edgeone-china' } as const;

const camRefusal = /^(AuthFailure|UnauthorizedOperation|OperationDenied)/;

async function edgeoneGaps(
  site: keyof typeof edgeoneGateways,
  { token }: Credential<'edgeone'>,
  signal: AbortSignal,
): Promise<PermissionGap[]> {
  const call = async (action: string, params: object) => {
    const reply = await request<EdgeOneEnvelope | null>(
      edgeoneProviders[site],
      edgeoneGateways[site],
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ Action: action, ...params }),
      },
      readEdgeOneError,
      signal,
    );
    if (!reply.ok) return { ok: false, code: reply.failure?.code ?? null };
    const failed =
      (reply.value?.Code !== undefined && reply.value.Code !== 0) ||
      Boolean(reply.value?.Data?.Response?.Error);
    return { ok: !failed, code: failed ? readEdgeOneError(reply.value, '').code : null };
  };
  if (!(await call('TokenPing', {})).ok) return [];
  const projects = await call('DescribePagesProjects', {
    Offset: 0,
    Limit: 1,
    OrderBy: 'CreatedOn',
  });
  return !projects.ok && camRefusal.test(projects.code ?? '') ? [edgeoneCam] : [];
}

const checks: {
  [P in SiteProvider]: (credential: Credential<P>, signal: AbortSignal) => Promise<PermissionGap[]>;
} = {
  cloudflare: cloudflareGaps,
  netlify: netlifyGaps,
  vercel: vercelGaps,
  edgeone: (credential, signal) => edgeoneGaps('global', credential, signal),
  'edgeone-china': (credential, signal) => edgeoneGaps('china', credential, signal),
};

export function permissionGaps<P extends SiteProvider>(
  provider: P,
  credential: Credential<P>,
  signal: AbortSignal,
): Promise<PermissionGap[]> {
  const check = checks[provider] as (
    credential: Credential<P>,
    signal: AbortSignal,
  ) => Promise<PermissionGap[]>;
  return check(credential, signal);
}
