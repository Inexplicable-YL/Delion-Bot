import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import {
  GlobeAltIcon,
  ListBulletIcon,
  PlusIcon,
  Squares2X2Icon,
} from '@heroicons/react/24/outline';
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
import { startChat as openChat } from './site-chat';

const filters = ['all', 'published', 'unpublished'] as const;
const layouts = ['list', 'grid'] as const;

export function SitesPage({
  navigate,
  target,
}: {
  navigate: Navigate;
  target: NavTargets['sites'];
}) {
  const [scrolled, setScrolled] = useState(false);
  const [filter, setFilter] = useState<(typeof filters)[number]>('all');
  const [layout, setLayout] = useState<(typeof layouts)[number]>('list');
  const status = useCredentialStatus();
  const sites = useSites();
  const configured = status.data ? Object.values(status.data.configured).some(Boolean) : true;
  const hasSites = Boolean(sites.data?.length);
  const openSettings = () => navigate({ page: 'settings', section: 'sites' });
  const startChat = useMutation({
    mutationFn: (request: Parameters<typeof openChat>[1]) => openChat(navigate, request),
    onError: (error) =>
      showToast({ variant: 'error', title: '无法打开对话', description: errorMessage(error) }),
  });
  const busy = !window.delionBot || startChat.isPending;
  const examples = (
    <SiteExamples
      disabled={busy}
      onChoose={(prompt) =>
        startChat.mutate({
          text: `${CHAT_TOKEN_CHARACTER} ${prompt}`,
          token: { kind: 'skill', name: 'deploy-site', origin: 'builtin' },
        })
      }
    />
  );
  return (
    <div
      className="catalog-scroll min-h-0 min-w-0 flex-1 overflow-y-auto bg-page text-ink"
      data-scrolled={scrolled}
      onScroll={(event) => setScrolled(event.currentTarget.scrollTop > 0)}
    >
      <div className="@container mx-auto grid w-full max-w-library grid-cols-1 content-start gap-2 px-app pb-8">
        <div
          className={cn(
            'catalog-heading sticky -top-6 z-sticky -mx-app grid gap-4 border-b px-app pt-10 pb-4 transition-colors duration-base',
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
              <Button
                disabled={busy}
                onClick={() => startChat.mutate(newSitePrompt)}
                variant="accent"
              >
                <PlusIcon />
                创建新网站
              </Button>
            </div>
          </header>
          {hasSites && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <SegmentedControl
                aria-label="网站状态"
                labels={{ all: '全部', published: '已发布', unpublished: '已撤销发布' }}
                onChange={setFilter}
                options={filters}
                value={filter}
              />
              <SegmentedControl
                aria-label="网站布局"
                compact
                icons={{ list: ListBulletIcon, grid: Squares2X2Icon }}
                labels={{ list: '列表', grid: '网格' }}
                onChange={setLayout}
                options={layouts}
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
              className="rounded-card py-10 shadow-hairline"
              description="发布成功的网站会显示在这里。"
              icon={GlobeAltIcon}
              title="还没有发布过网站"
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
