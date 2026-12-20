import { t as i18nT } from '../../../core/protocol/i18n';
import { providerNames, siteTitle, unpublishRefusal, type DeployedSite } from '../contract';
import { cloudflareApi, cloudflareWrite } from './adapters/cloudflare';
import { netlifyBase, netlifyEndpoint, netlifyHeaders, readNetlifyError } from './adapters/netlify';
import { readVercelError, vercelAuth, vercelEndpoint, vercelUrl } from './adapters/vercel';
import { credentialFor, type Credential } from './credentials';
import { DeployError, localFailure } from './errors';
import { send } from './http';
import {
  clearPendingDomain,
  getSite,
  setCustomDomain,
  setUnpublished,
  unpublishedState,
  type Unpublished,
} from './registry';

type Domains = Unpublished['domains'];

interface WorkerDomain {
  id: string;
  hostname: string;
  zone_id: string;
}

const script = (site: DeployedSite) => `/workers/scripts/${encodeURIComponent(site.projectRef)}`;

const workersDev = (
  credential: Credential<'cloudflare'>,
  site: DeployedSite,
  enabled: boolean,
  signal: AbortSignal,
) =>
  cloudflareWrite(
    credential,
    enabled ? 'republish' : 'unpublish',
    `${script(site)}/subdomain`,
    { method: 'POST', body: JSON.stringify({ enabled, previews_enabled: enabled }) },
    signal,
  );

const attachDomain = (
  credential: Credential<'cloudflare'>,
  site: DeployedSite,
  domain: Domains[number],
  signal: AbortSignal,
) =>
  cloudflareWrite(
    credential,
    'republish',
    '/workers/domains',
    {
      method: 'PUT',
      body: JSON.stringify({
        hostname: domain.hostname,
        service: site.projectRef,
        zone_id: domain.zoneId,
      }),
    },
    signal,
  );

const reason = (error: unknown) =>
  error instanceof DeployError
    ? error.failure.message
    : error instanceof Error
      ? error.message
      : String(error);

async function cloudflareOffline(site: DeployedSite, signal: AbortSignal): Promise<Domains> {
  const credential = credentialFor('cloudflare');
  const bound = await cloudflareApi<WorkerDomain[]>(
    credential,
    'unpublish',
    `/workers/domains?service=${encodeURIComponent(site.projectRef)}`,
    {},
    signal,
  );
  const isBound = (name: string) => bound.some((domain) => domain.hostname === name);
  if (site.customDomain && !isBound(site.customDomain)) setCustomDomain(site.id, null);
  for (const { domain } of site.pendingDomains)
    if (!isBound(domain)) clearPendingDomain(site.id, domain);
  await workersDev(credential, site, false, signal);
  const detached: Domains = [];
  try {
    for (const domain of bound) {
      await cloudflareWrite(
        credential,
        'unpublish',
        `/workers/domains/${encodeURIComponent(domain.id)}`,
        { method: 'DELETE' },
        signal,
      );
      detached.push({ hostname: domain.hostname, zoneId: domain.zone_id });
    }
  } catch (error) {
    const undo = AbortSignal.timeout(30_000);
    const left = [...detached];
    try {
      for (const domain of detached) {
        await attachDomain(credential, site, domain, undo);
        left.shift();
      }
      await workersDev(credential, site, true, undo);
    } catch (rollback) {
      setUnpublished(site.id, { at: new Date().toISOString(), domains: left });
      const names = left.map((domain) => domain.hostname).join('、');
      throw localFailure(
        'unpublish',
        i18nT('deploy.undo_publication_not_completed', {
          value0: reason(error),
          value1: reason(rollback),
          value2: names ? i18nT('deploy.has_been_unbound', { value0: names }) : '',
        }),
        'cloudflare',
      );
    }
    throw error;
  }
  return detached;
}

async function cloudflareOnline(site: DeployedSite, domains: Domains, signal: AbortSignal) {
  const credential = credentialFor('cloudflare');
  await workersDev(credential, site, true, signal);
  const failed: string[] = [];
  for (const domain of domains)
    await attachDomain(credential, site, domain, signal).catch((error: unknown) => {
      failed.push(`${domain.hostname}（${reason(error)}）`);
      if (site.customDomain === domain.hostname) setCustomDomain(site.id, null);
      clearPendingDomain(site.id, domain.hostname);
    });
  return failed;
}

async function netlifySwitch(
  site: DeployedSite,
  action: 'disable' | 'enable',
  signal: AbortSignal,
) {
  const credential = credentialFor('netlify');
  const query =
    action === 'disable' ? `?reason=${encodeURIComponent('Unpublished in Nisyro')}` : '';
  await send(
    netlifyEndpoint(action === 'disable' ? 'unpublish' : 'republish', signal),
    `${netlifyBase}/sites/${encodeURIComponent(site.projectRef)}/${action}${query}`,
    { method: 'PUT', headers: netlifyHeaders(credential) },
    readNetlifyError,
  );
}

async function vercelSwitch(site: DeployedSite, action: 'pause' | 'unpause', signal: AbortSignal) {
  const credential = credentialFor('vercel');
  await send(
    vercelEndpoint(action === 'pause' ? 'unpublish' : 'republish', signal),
    vercelUrl(credential, `/v1/projects/${encodeURIComponent(site.projectRef)}/${action}`),
    { method: 'POST', headers: vercelAuth(credential) },
    readVercelError,
  );
}

export async function unpublishSite(id: string, signal: AbortSignal) {
  const site = getSite(id);
  const name = i18nT(providerNames[site.provider]);
  if (site.unpublishedAt)
    return {
      message: i18nT('deploy.has_been_unpublished', {
        value0: siteTitle(site),
      }),
    };
  const refusal = unpublishRefusal(site.provider);
  if (refusal) throw localFailure('unpublish', refusal, site.provider);
  let domains: Domains = [];
  if (site.provider === 'cloudflare') domains = await cloudflareOffline(site, signal);
  else if (site.provider === 'netlify') await netlifySwitch(site, 'disable', signal);
  else await vercelSwitch(site, 'pause', signal);
  setUnpublished(site.id, { at: new Date().toISOString(), domains });
  return {
    message: i18nT('deploy.has_been_unpublished_on', { value0: name, value1: siteTitle(site) }),
  };
}

export async function republishSite(id: string, signal: AbortSignal) {
  const site = getSite(id);
  const state = unpublishedState(id);
  if (!state)
    return {
      message: i18nT('deploy.has_not_been_unpublished', {
        value0: siteTitle(site),
      }),
    };
  let failed: string[] = [];
  if (site.provider === 'cloudflare') failed = await cloudflareOnline(site, state.domains, signal);
  else if (site.provider === 'netlify') await netlifySwitch(site, 'enable', signal);
  else if (site.provider === 'vercel') await vercelSwitch(site, 'unpause', signal);
  setUnpublished(site.id, null);
  return {
    message: i18nT('deploy.has_been_brought_back', {
      value0: i18nT(providerNames[site.provider]),
      value1: siteTitle(site),
    }),
    ...(failed.length && {
      warning: i18nT('deploy.these_custom_domain_names', { value0: failed.join('；') }),
    }),
  };
}
