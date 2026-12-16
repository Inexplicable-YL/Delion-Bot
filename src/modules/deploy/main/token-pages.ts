import { shell } from 'electron';
import type { edgeoneSites, SiteProvider } from '../contract';

const tokenPages = {
  cloudflare:
    'https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=%5B%7B%22key%22%3A%22workers_scripts%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22account_settings%22%2C%22type%22%3A%22read%22%7D%5D&accountId=%2A&zoneId=all&name=Delion%20Bot',
  netlify: 'https://app.netlify.com/user/applications#personal-access-tokens',
  vercel: 'https://vercel.com/account/tokens',
  edgeone: {
    global: 'https://console.tencentcloud.com/edgeone/makers',
    china: 'https://console.cloud.tencent.com/edgeone/pages?tab=api',
  },
} as const;

export function openTokenPage({
  provider,
  site,
}: {
  provider: SiteProvider;
  site: (typeof edgeoneSites)[number];
}) {
  return shell.openExternal(
    provider === 'edgeone' ? tokenPages.edgeone[site] : tokenPages[provider],
  );
}
