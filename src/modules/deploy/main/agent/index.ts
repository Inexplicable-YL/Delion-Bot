import { z } from 'zod';
import type { CommandDomain } from '../../../../core/capabilities/commands';
import { ToolError, tool } from '../../../../core/capabilities/domain-tools';
import { composeDomain, domainTarget, isEdgeOne, providerNames, siteTitle } from '../../contract';
import {
  bindDomain,
  checkDomain,
  dnsPlan,
  domainOptions,
  domainStatus,
  pendingDomains,
  recentCheck,
} from '../domains';
import { credentialFor, credentialStatus } from '../credentials';
import { failureOutcome } from '../errors';
import { getSite, listSites } from '../registry';
import { removeSite } from '../remove';
import skill from './skill/SKILL.md?raw';

async function onPlatform<T extends object>(
  siteId: string,
  stage: string,
  work: (signal: AbortSignal) => Promise<T>,
) {
  const site = getSite(siteId);
  credentialFor(site.provider);
  try {
    return { ok: true as const, ...(await work(AbortSignal.timeout(90_000))) };
  } catch (error) {
    if (error instanceof ToolError) throw error;
    return failureOutcome(error, site.provider, stage);
  }
}

export const deployDomain = {
  name: 'site',
  description:
    'List websites this app has published to the user’s own Cloudflare, Netlify, Vercel or EdgeOne account, bind custom domains to them, and delete them.',
  skill: { name: 'deploy-site', files: [{ path: 'SKILL.md', content: skill }] },
  commands: {
    site_list: tool(
      'read',
      'List registered websites and which publishing platforms have credentials. Run before site_deploy so the user can choose between a new site and updating one of these. title is the name shown to the user; unpublished sites are offline and cannot be updated until the user brings them back online on the 网站 page. Show one address per site. Prefer customDomain, the newest working custom domain, over url. pendingDomains are not visitor addresses (run site_domain_status for their state).',
      z.object({}),
      () => {
        const status = credentialStatus();
        return {
          sites: listSites().map((site) => ({
            siteId: site.id,
            name: site.name,
            title: siteTitle(site),
            provider: site.provider,
            url: site.url,
            unpublished: Boolean(site.unpublishedAt),
            customDomain: site.customDomain ? `https://${site.customDomain}` : null,
            pendingDomains: pendingDomains(site.id),
            directory: site.workspaceDir,
            lastDeployedAt: site.lastState.deployedAt,
            fileCount: site.lastState.fileCount,
          })),
          platforms: Object.entries(status.configured).map(([provider, configured]) => ({
            provider,
            name: providerNames[provider as keyof typeof providerNames],
            configured,
            default: status.defaultProvider === provider,
          })),
        };
      },
    ),
    site_domain_options: tool(
      'read',
      'Look up custom domains for a registered website: domains already bound and their state, the main domains (apex) found in the user’s configured platform accounts with how each would be bound, and the platform’s rules. Run this first, then ask the user, in this order: which main domain (list the usable ones), then what subdomain to put in front of it (@ means the main domain itself). On Netlify, Vercel and EdgeOne, also say the user can name another main domain that is not listed; on Cloudflare only a listed one works. Never suggest or pick a full hostname yourself. taken lists hostnames that other websites in this app already use or are still waiting on, on any platform: never offer one of them as an example or suggestion.',
      z.object({ siteId: z.uuid() }),
      ({ siteId }) => onPlatform(siteId, 'domains', (signal) => domainOptions(siteId, signal)),
    ),
    site_domain_check: tool(
      'read',
      'Check a custom domain for conflicts before binding it: whether the exact hostname already has DNS records, is bound to another site or project on the platform, or is used by another site in this app. apex must be one of the main domains site_domain_options found, or on Netlify, Vercel and EdgeOne another main domain the user named; subdomain is what the user typed, or @ for the main domain itself. Run it before every site_domain_bind. If any conflict has blocking true, tell the user and do not call site_domain_bind. If a conflict has ask true, tell the user what it says and ask whether to go on or use another domain; call site_domain_bind only after they say to go on.',
      domainTarget.extend({ siteId: z.uuid() }),
      ({ siteId, ...target }) =>
        onPlatform(siteId, 'check', (signal) => checkDomain(siteId, target, signal)),
    ),
    site_domain_bind: tool(
      'restrictedWrite',
      'Bind a custom domain the user chose to a registered website on its platform, after site_domain_check found no blocking conflict. Takes the same apex and subdomain. Checks again and refuses on a blocking conflict. Returns the state, any DNS records the user still has to add at their DNS provider (repeat them to the user exactly), and check: what the conflict check looked at (checked) and what it found (conflicts), which you tell the user too.',
      domainTarget.extend({ siteId: z.uuid() }),
      ({ siteId, ...target }) =>
        onPlatform(siteId, 'bind', (signal) => bindDomain(siteId, target, signal)),
      ({ siteId, ...target }) => {
        const site = getSite(siteId);
        const platform = providerNames[site.provider];
        const domain = composeDomain(target);
        const check = recentCheck(siteId, domain);
        const risks =
          check?.conflicts.filter((conflict) => conflict.ask || conflict.blocking) ?? [];
        const dns = dnsPlan(site, target.apex);
        return {
          title: '绑定自定义域名',
          fields: [
            ...risks.map((risk) => ({ label: '请先确认', value: risk.message })),
            { label: '域名', value: domain },
            { label: '网站', value: site.name },
            { label: '平台', value: platform },
            ...(dns ? [{ label: '解析', value: dns }] : []),
            ...(isEdgeOne(site.provider)
              ? [
                  ...(!risks.length
                    ? [{ label: '备案', value: '加速区域含中国大陆时，域名须已备案。' }]
                    : []),
                  {
                    label: '证书',
                    value: credentialStatus().certificateKey[site.provider]
                      ? '解析生效后自动申请并部署免费证书。'
                      : '解析生效后，需在 EdgeOne 域名管理中申请证书。',
                  },
                ]
              : []),
          ],
        };
      },
    ),
    site_domain_status: tool(
      'read',
      'Check again whether the custom domains bound to a registered website work: run after the user says they added the DNS records.',
      z.object({ siteId: z.uuid() }),
      ({ siteId }) =>
        onPlatform(siteId, 'domains', async (signal) => ({
          domains: await domainStatus(siteId, signal),
        })),
    ),
    site_delete: tool(
      'restrictedWrite',
      'Delete a registered website from its platform and remove it from the registry. Ask the user to confirm first; this takes the site offline and cannot be undone.',
      z.object({ siteId: z.uuid() }),
      ({ siteId }) => removeSite(siteId),
      ({ siteId }) => {
        const site = getSite(siteId);
        return {
          title: '删除网站',
          fields: [
            { label: '网站', value: site.name },
            { label: '平台', value: providerNames[site.provider] },
            {
              label: '网址',
              value: site.customDomain ? `https://${site.customDomain}` : site.url,
            },
            { label: '影响', value: '网站将立即下线，删除后无法恢复。' },
          ],
        };
      },
    ),
  },
} satisfies CommandDomain;
