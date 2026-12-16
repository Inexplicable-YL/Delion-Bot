import type { Navigate } from '../../../app/module';
import { Button } from '../../../ui/Button';
import { SectionHeader } from '../../../ui/SectionHeader';
import { SiteList } from './SiteList';
import { useCredentialStatus } from './client';

export function SitesPage({ navigate }: { navigate: Navigate }) {
  const status = useCredentialStatus();
  const configured = status.data ? Object.values(status.data.configured).some(Boolean) : true;
  return (
    <div className="min-w-0 flex-1 overflow-y-auto bg-page">
      <div className="mx-auto grid w-full max-w-reading gap-8 px-app pt-app pb-8">
        <SectionHeader
          action={
            <Button
              onClick={() => navigate({ page: 'settings', section: 'sites' })}
              size="sm"
              variant="secondary"
            >
              平台凭据
            </Button>
          }
          description="Agent 发布到 Cloudflare、Netlify、Vercel 或 EdgeOne 的静态网站。只有发布成功的网站会登记在这里。"
          title="网站"
        />
        {!configured && (
          <p className="text-ui-callout text-ink-2">
            还没有保存任何平台的凭据。发布前请先在「设置 › 网站发布」添加至少一个平台。
          </p>
        )}
        <SiteList onOpenSettings={() => navigate({ page: 'settings', section: 'sites' })} />
      </div>
    </div>
  );
}
