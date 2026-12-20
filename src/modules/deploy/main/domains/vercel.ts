import { t as i18nT } from '../../../../core/protocol/i18n';
import type { DnsRecord } from '../../contract';
import type { Credential } from '../credentials';
import { DeployError } from '../errors';
import { json } from '../http';
import { readVercelError, vercelAuth, vercelEndpoint, vercelUrl } from '../adapters/vercel';
import {
  apexOf,
  deepestZone,
  recordAnswers,
  type DomainAdapter,
  type PlatformBinding,
} from './types';

type Vercel = Credential<'vercel'>;

interface ProjectDomain {
  name: string;
  apexName?: string;
  verified?: boolean;
  verification?: { type: string; domain: string; value: string }[];
  redirect?: string | null;
  gitBranch?: string | null;
}

interface ProjectDomainOwner {
  name: string;
  projectId: string;
}

interface DomainConfig {
  misconfigured?: boolean;
  recommendedIPv4?: { rank: number; value: string[] }[];
  recommendedCNAME?: { rank: number; value: string }[];
}

const first = <T extends { rank: number }>(list: T[] | undefined) =>
  list?.toSorted((a, b) => a.rank - b.rank)[0];

const request = <T>(
  credential: Vercel,
  stage: string,
  path: string,
  signal: AbortSignal,
  init: RequestInit = {},
) =>
  json<T>(
    vercelEndpoint(stage, signal),
    vercelUrl(credential, path),
    {
      ...init,
      headers: vercelAuth(
        credential,
        typeof init.body === 'string' ? { 'Content-Type': 'application/json' } : {},
      ),
    },
    readVercelError,
  );

const outsideAccount = (error: unknown) =>
  error instanceof DeployError && (error.failure.status === 403 || error.failure.status === 404);

const projectDomain = (credential: Vercel, ref: string, domain: string, signal: AbortSignal) =>
  request<ProjectDomain>(
    credential,
    'domains',
    `/v9/projects/${encodeURIComponent(ref)}/domains/${encodeURIComponent(domain)}`,
    signal,
  );

function pointing(domain: ProjectDomain, config: DomainConfig): DnsRecord | null {
  if (!config.misconfigured) return null;
  const apex = (domain.apexName ?? apexOf(domain.name)) === domain.name;
  const ip = first(config.recommendedIPv4)?.value[0];
  const cname = first(config.recommendedCNAME)?.value;
  if (apex && ip) return { type: 'A', name: domain.name, value: ip };
  if (!apex && cname) return { type: 'CNAME', name: domain.name, value: cname };
  return null;
}

async function describe(
  credential: Vercel,
  ref: string,
  domain: ProjectDomain,
  signal: AbortSignal,
): Promise<PlatformBinding> {
  const config = await request<DomainConfig>(
    credential,
    'domains',
    `/v6/domains/${encodeURIComponent(domain.name)}/config?projectIdOrName=${encodeURIComponent(ref)}`,
    signal,
  );
  const verified = domain.verified !== false;
  const target = pointing(domain, config);
  const records = [
    ...(verified
      ? []
      : (domain.verification ?? []).map(({ type, domain: name, value }) => ({
          type,
          name,
          value,
        }))),
    ...(target ? [target] : []),
  ];

  return {
    domain: domain.name,
    ready: verified && !config.misconfigured,
    records,
    note: !verified
      ? i18nT('deploy.this_domain_name_has')
      : config.misconfigured
        ? i18nT('deploy.please_add_this_record_2')
        : i18nT('deploy.vercel_shows_that_the'),
  };
}

async function hostedApex(credential: Vercel, domain: string, signal: AbortSignal) {
  const apex = apexOf(domain);
  const found = await request<{ domain?: { serviceType?: string } }>(
    credential,
    'domains',
    `/v5/domains/${encodeURIComponent(apex)}`,
    signal,
  ).catch((error: unknown) => {
    if (outsideAccount(error)) return null;
    throw error;
  });
  return found?.domain?.serviceType === 'zeit.world' ? apex : null;
}

async function onVercelDns(credential: Vercel, binding: PlatformBinding, signal: AbortSignal) {
  if (binding.ready || binding.records.some((record) => record.type === 'TXT')) return binding;
  const apex = await hostedApex(credential, binding.domain, signal);
  if (!apex) return binding;
  return {
    ...binding,
    records: [],
    note: i18nT('deploy.the_dns_of_the_3', { value0: apex }),
  };
}

async function projectName(credential: Vercel, id: string, signal: AbortSignal) {
  const project = await request<{ name?: string }>(
    credential,
    'check',
    `/v9/projects/${encodeURIComponent(id)}`,
    signal,
  ).catch(() => null);
  return project?.name ?? id;
}

export const vercelDomains: DomainAdapter<Vercel> = {
  async zones(credential, signal) {
    const result = await request<{ domains?: { name: string; serviceType?: string }[] }>(
      credential,
      'zones',
      '/v5/domains?limit=100',
      signal,
    );
    return (result.domains ?? []).map((domain) => ({
      name: domain.name,
      dnsHere: domain.serviceType === 'zeit.world',
      active: true,
    }));
  },

  async bind(credential, site, domain, signal) {
    const ref = site.projectRef;
    const added = await request<ProjectDomain>(
      credential,
      'bind',
      `/v10/projects/${encodeURIComponent(ref)}/domains`,
      signal,
      { method: 'POST', body: JSON.stringify({ name: domain }) },
    ).catch(async (error: unknown) => {
      if (!(error instanceof DeployError) || error.failure.status !== 409) throw error;
      return projectDomain(credential, ref, domain, signal).catch(() => {
        throw error;
      });
    });
    return onVercelDns(credential, await describe(credential, ref, added, signal), signal);
  },

  async owner(credential, site, domain, signal) {
    const listed = await request<{ projectDomains?: ProjectDomainOwner[] }>(
      credential,
      'check',
      `/v1/domains/${encodeURIComponent(apexOf(domain))}/project-domains?limit=100`,
      signal,
    )
      .then((result) => result.projectDomains ?? [])
      .catch(async (error: unknown) => {
        if (!outsideAccount(error)) throw error;
        const own = await projectDomain(credential, site.projectRef, domain, signal).catch(
          (missing: unknown) => {
            if (outsideAccount(missing)) return null;
            throw missing;
          },
        );
        return own ? [{ name: own.name, projectId: site.projectRef }] : [];
      });
    const matching = listed.filter((entry) => entry.name === domain);
    const other = matching.find((entry) => entry.projectId !== site.projectRef);
    return {
      here: matching.some((entry) => entry.projectId === site.projectRef),
      elsewhere: other
        ? i18nT('deploy.vercel_item', {
            value0: await projectName(credential, other.projectId, signal),
          })
        : null,
    };
  },

  pointsHere: (answer) =>
    answer.type === 'CNAME'
      ? /(^|\.)vercel-dns(-\d+)?\.com$|\.vercel\.app$/.test(answer.value)
      : /^(76\.76\.21|216\.198\.79)\./.test(answer.value),

  async dnsRecords(credential, _site, domain, signal) {
    const owned = await request<{ domains?: { name: string; serviceType?: string }[] }>(
      credential,
      'zones',
      '/v5/domains?limit=100',
      signal,
    );
    const zone = deepestZone(
      domain,
      (owned?.domains ?? []).filter((entry) => entry.serviceType === 'zeit.world'),
    );
    if (!zone) return null;
    const name = domain === zone.name ? '' : domain.slice(0, -zone.name.length - 1);
    const result = await request<{ records?: { name: string; type: string; value: string }[] }>(
      credential,
      'zones',
      `/v4/domains/${encodeURIComponent(zone.name)}/records?limit=100`,
      signal,
    );
    return recordAnswers((result?.records ?? []).filter((record) => record.name === name));
  },

  async bindings(credential, site, signal) {
    const ref = site.projectRef;
    const result = await request<{ domains?: ProjectDomain[] }>(
      credential,
      'domains',
      `/v9/projects/${encodeURIComponent(ref)}/domains?redirects=false`,
      signal,
    );
    const custom = (result.domains ?? []).filter(
      (domain) => !domain.name.endsWith('.vercel.app') && !domain.redirect && !domain.gitBranch,
    );
    return Promise.all(
      custom.map(async (domain) => {
        const checked =
          domain.verified === false
            ? await request<ProjectDomain>(
                credential,
                'verify',
                `/v9/projects/${encodeURIComponent(ref)}/domains/${encodeURIComponent(domain.name)}/verify`,
                signal,
                { method: 'POST' },
              ).catch(() => domain)
            : domain;
        return onVercelDns(credential, await describe(credential, ref, checked, signal), signal);
      }),
    );
  },
};
