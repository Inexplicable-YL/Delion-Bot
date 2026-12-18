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
        `撤销发布没有做完：${reason(error)}。想恢复原状时又失败了：${reason(rollback)}。workers.dev 地址已经关闭${names ? `，${names} 已解绑` : ''}，所以先把它标成已撤销发布，可在「网站 › 管理 › 发布」恢复上线。`,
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
  let failed: string[] = [];
  if (site.provider === 'cloudflare') failed = await cloudflareOnline(site, state.domains, signal);
  else if (site.provider === 'netlify') await netlifySwitch(site, 'enable', signal);
  else if (site.provider === 'vercel') await vercelSwitch(site, 'unpause', signal);
  setUnpublished(site.id, null);
  return {
    message: `已在 ${providerNames[site.provider]} 上恢复上线「${siteTitle(site)}」，平台可能要过几分钟才能打开。`,
    ...(failed.length && {
      warning: `这些自定义域名没能绑回去：${failed.join('；')}。可以在站点设置里用「添加域名」重新绑定。`,
    }),
  };
}
