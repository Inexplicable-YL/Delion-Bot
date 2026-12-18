import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { ListBulletIcon, PlusIcon, Squares2X2Icon } from '@heroicons/react/24/outline';
import type { Navigate, NavTargets } from '../../../app/module';
import { CHAT_TOKEN_CHARACTER } from '../../../core/protocol/chat-input';
import { errorMessage } from '../../../core/protocol/contract';
import { Button } from '../../../ui/Button';
import { EmptyState } from '../../../ui/EmptyState';
import { cn } from '../../../ui/cn';
import { SegmentedControl } from '../../../ui/SegmentedControl';
import { showToast } from '../../../ui/Toast';
import { SiteExamples, newSitePrompt } from './SiteExamples';
import { SiteList } from './SiteList';
import { useCredentialStatus, useSites } from './client';
import { siteLayouts, useSitePreferences } from './preferences';
import { startChat as openChat } from './site-chat';

const filters = ['all', 'published', 'unpublished'] as const;

export function SitesPage({
  navigate,
  target,
}: {
  navigate: Navigate;
  target: NavTargets['sites'];
}) {
  const [scrolled, setScrolled] = useState(false);
  const [filter, setFilter] = useState<(typeof filters)[number]>('all');
  const layout = useSitePreferences((state) => state.layout);
  const status = useCredentialStatus();
  const sites = useSites();
  const configured = status.data ? Object.values(status.data.configured).some(Boolean) : true;
  const hasSites = Boolean(sites.data?.length);
  const openSettings = () => navigate({ page: 'settings', section: 'sites' });
  const startChat = useMutation({
    mutationFn: (prompt: string) =>
      openChat(navigate, {
        text: `${CHAT_TOKEN_CHARACTER} ${prompt}`,
        token: { kind: 'skill', name: 'deploy-site', origin: 'builtin' },
      }),
    onError: (error) =>
      showToast({ variant: 'error', title: '无法打开对话', description: errorMessage(error) }),
  });
  const busy = !window.delionBot || startChat.isPending;
  const create = (
    <Button disabled={busy} onClick={() => startChat.mutate(newSitePrompt)} variant="accent">
      <PlusIcon />
      创建新网站
    </Button>
  );
  const examples = <SiteExamples disabled={busy} onChoose={(prompt) => startChat.mutate(prompt)} />;
  return (
    <div
      className="catalog-scroll min-h-0 min-w-0 flex-1 overflow-y-auto bg-page text-ink"
      data-scrolled={scrolled}
      onScroll={(event) => setScrolled(event.currentTarget.scrollTop > 0)}
    >
      <div className="@container mx-auto flex min-h-full w-full max-w-library flex-col gap-2 px-app pb-8">
        <div
          className={cn(
            'catalog-heading sticky -top-6 z-sticky -mx-app grid border-b px-app pt-10 pb-4 transition-colors duration-base',
            hasSites ? 'gap-4' : 'gap-3',
            scrolled
              ? 'border-line bg-page/90 backdrop-blur-(--toolbar-scroll-blur)'
              : 'border-transparent',
          )}
        >
          <header className="flex flex-wrap items-center justify-between gap-app-gap">
            <h1 className="min-w-0 truncate text-ui-large-title font-normal">网站</h1>
            <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
              <Button onClick={openSettings} variant="secondary">
                平台凭据
              </Button>
              {hasSites && create}
            </div>
          </header>
          {sites.data && !hasSites && (
            <p className="text-ui-body text-ink-2">从一句想法，到一个可以分享的网站。</p>
          )}
          {hasSites && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <SegmentedControl
                aria-label="网站状态"
                labels={{ all: '全部', published: '已发布', unpublished: '未发布' }}
                onChange={setFilter}
                options={filters}
                value={filter}
              />
              <SegmentedControl
                aria-label="网站布局"
                compact
                icons={{ list: ListBulletIcon, grid: Squares2X2Icon }}
                labels={{ list: '列表', grid: '网格' }}
                onChange={(layout) => useSitePreferences.setState({ layout })}
                options={siteLayouts}
                value={layout}
              />
            </div>
          )}
        </div>
        {!configured && (
          <p className="text-ui-callout text-ink-2">
            还没有保存任何平台的凭据。发布前请先在「设置 › 网站发布」添加至少一个平台。
          </p>
        )}
        {sites.data && !hasSites && examples}
        <SiteList
          activeSiteId={target.siteId}
          empty={
            <EmptyState
              action={create}
              className="mt-6 flex-1 rounded-card shadow-hairline in-data-wallpaper:backdrop-filter-(--wallpaper-filter)"
              title="暂无站点"
            />
          }
          filter={filter}
          layout={layout}
          navigate={navigate}
          onOpenSettings={openSettings}
        />
      </div>
    </div>
  );
}
