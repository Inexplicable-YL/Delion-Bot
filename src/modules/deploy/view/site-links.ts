import { errorMessage } from '../../../core/protocol/contract';
import { showToast } from '../../../ui/Toast';
import { type DeployedSite, type SiteAccess, type SiteProvider } from '../contract';
import { deployClient } from './client';

const timeFormat = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' });
const dayFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
});
export const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

export function hostOf(url: string) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export function domainUrl(domain: string) {
  return /^https?:\/\//.test(domain) ? domain : `https://${domain}`;
}

export const isPreview = (site: DeployedSite) => site.lastState.access?.kind === 'preview';

export const previewOnly = (site: DeployedSite) => isPreview(site) && !site.customDomain;

export const siteAddress = (site: DeployedSite) =>
  site.customDomain ? domainUrl(site.customDomain) : site.url;

const accessPill: Record<
  SiteAccess['kind'],
  { label: string; tone: 'green' | 'orange' | 'neutral' }
> = {
  public: { label: '任何人可打开', tone: 'green' },
  restricted: { label: '访客打不开', tone: 'orange' },
  preview: { label: '只能用预览链接', tone: 'orange' },
  regional: { label: '中国大陆打不开', tone: 'orange' },
  unchecked: { label: '未确认能否打开', tone: 'neutral' },
};

export function shownAccess(site: DeployedSite) {
  const access = site.lastState.access;
  if (!access) return null;
  if (access.kind === 'preview' && site.customDomain)
    return {
      pill: { label: '自定义域名可打开', tone: 'green' as const },
      note: `访客用自定义域名 ${site.customDomain} 打开。EdgeOne 的默认域名仍然不能直接打开（会返回 401）。`,
    };
  return { pill: accessPill[access.kind], note: access.note };
}

export function updatedLabel(iso: string, now: number) {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} 天前`;
  return dayFormat.format(new Date(iso));
}

const noVisitorData: Record<SiteProvider, string> = {
  cloudflare: 'Cloudflare 的 API 令牌现在没有读取统计的权限，所以读不到访客数。',
  netlify: 'Netlify 没有可以读取访客统计的公开接口，所以读不到访客数。',
  vercel:
    'Vercel 要在项目里开启 Web Analytics 并在网页里加上它的统计脚本才有访客数，Delion Bot 现在还不读取。',
  edgeone: 'EdgeOne Pages 的 API 令牌不能读取访问统计，所以读不到访客数。',
  'edgeone-china': 'EdgeOne Pages 的 API 令牌不能读取访问统计，所以读不到访客数。',
};

export const visitorDataNote = (provider: SiteProvider) => noVisitorData[provider];

function expiry(expiresAt: string | null) {
  return expiresAt ? `约 3 小时内有效，到 ${timeFormat.format(new Date(expiresAt))} 失效` : '';
}

export async function copyLink(site: DeployedSite) {
  try {
    const link = await deployClient.copyLink(site.id);
    showToast(
      link.expiresAt
        ? { variant: 'success', title: '已复制预览链接', description: expiry(link.expiresAt) }
        : { variant: 'success', title: '已复制链接', description: link.url },
    );
  } catch (error) {
    showToast({
      variant: 'error',
      title: '复制失败',
      description: previewOnly(site) ? errorMessage(error) : `请手动复制：${siteAddress(site)}`,
    });
  }
}

export async function openPreview(site: DeployedSite) {
  try {
    const link = await deployClient.openPreview(site.id);
    showToast({ variant: 'success', title: '已打开预览链接', description: expiry(link.expiresAt) });
  } catch (error) {
    showToast({ variant: 'error', title: '没能打开预览链接', description: errorMessage(error) });
  }
}
