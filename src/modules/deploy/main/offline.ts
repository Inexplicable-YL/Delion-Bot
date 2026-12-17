import { providerNames, siteTitle, unpublishRefusal, type DeployedSite } from '../contract';
import { cloudflareApi } from './adapters/cloudflare';
import { netlifyBase, netlifyEndpoint, netlifyHeaders, readNetlifyError } from './adapters/netlify';
import { readVercelError, vercelAuth, vercelEndpoint, vercelUrl } from './adapters/vercel';
import { credentialFor, type Credential } from './credentials';
import { localFailure } from './errors';
import { send } from './http';
import { getSite, setUnpublished, unpublishedState, type Unpublished } from './registry';

type Domains = Unpublished['domains'];

interface WorkerDomain {
  id: string;
  hostname: string;
  zone_id: string;
}

const script = (site: DeployedSite) => `/workers/scripts/${encodeURIComponent(site.projectRef)}`;

async function cloudflareOffline(site: DeployedSite, signal: AbortSignal): Promise<Domains> {
  const credential = credentialFor('cloudflare');
  const bound = await cloudflareApi<WorkerDomain[]>(
    credential,
    'unpublish',
    `/workers/domains?service=${encodeURIComponent(site.projectRef)}`,
    {},
    signal,
  );
  const detached: Domains = [];
  try {
    for (const domain of bound) {
      await cloudflareApi(
        credential,
        'unpublish',
        `/workers/domains/${encodeURIComponent(domain.id)}`,
        { method: 'DELETE' },
        signal,
      );
      detached.push({ hostname: domain.hostname, zoneId: domain.zone_id });
    }
    await cloudflareApi(
      credential,
      'unpublish',
      `${script(site)}/subdomain`,
      { method: 'POST', body: JSON.stringify({ enabled: false, previews_enabled: false }) },
      signal,
    );
  } catch (error) {
    await attachDomains(credential, site, detached, AbortSignal.timeout(30_000)).catch(() => {});
    throw error;
  }
  return detached;
}

async function attachDomains(
  credential: Credential<'cloudflare'>,
  site: DeployedSite,
  domains: Domains,
  signal: AbortSignal,
) {
  for (const domain of domains)
    await cloudflareApi(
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
}

async function cloudflareOnline(site: DeployedSite, domains: Domains, signal: AbortSignal) {
  const credential = credentialFor('cloudflare');
  await cloudflareApi(
    credential,
    'republish',
    `${script(site)}/subdomain`,
    { method: 'POST', body: JSON.stringify({ enabled: true, previews_enabled: true }) },
    signal,
  );
  await attachDomains(credential, site, domains, signal);
}

async function netlifySwitch(
  site: DeployedSite,
  action: 'disable' | 'enable',
  signal: AbortSignal,
) {
  const credential = credentialFor('netlify');
  const query =
    action === 'disable' ? `?reason=${encodeURIComponent('Unpublished in Delion Bot')}` : '';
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
  const name = providerNames[site.provider];
  if (site.unpublishedAt) return { message: `「${siteTitle(site)}」已经撤销发布。` };
  const refusal = unpublishRefusal(site.provider);
  if (refusal) throw localFailure('unpublish', refusal, site.provider);
  let domains: Domains = [];
  if (site.provider === 'cloudflare') domains = await cloudflareOffline(site, signal);
  else if (site.provider === 'netlify') await netlifySwitch(site, 'disable', signal);
  else await vercelSwitch(site, 'pause', signal);
  setUnpublished(site.id, { at: new Date().toISOString(), domains });
  return {
    message: `已在 ${name} 上撤销发布「${siteTitle(site)}」。网站文件和设置都还在，可以随时恢复上线。`,
  };
}

export async function republishSite(id: string, signal: AbortSignal) {
  const site = getSite(id);
  const state = unpublishedState(id);
  if (!state) return { message: `「${siteTitle(site)}」没有撤销发布。` };
  if (site.provider === 'cloudflare') await cloudflareOnline(site, state.domains, signal);
  else if (site.provider === 'netlify') await netlifySwitch(site, 'enable', signal);
  else if (site.provider === 'vercel') await vercelSwitch(site, 'unpause', signal);
  setUnpublished(site.id, null);
  return {
    message: `已在 ${providerNames[site.provider]} 上恢复上线「${siteTitle(site)}」，平台可能要过几分钟才能打开。`,
  };
}
