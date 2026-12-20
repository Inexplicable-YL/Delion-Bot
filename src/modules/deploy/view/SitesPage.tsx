import { t as i18nT } from '../../../core/protocol/i18n';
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
      showToast({
        variant: 'error',
        title: i18nT('deploy.can_t_open_conversation'),
        description: errorMessage(error),
      }),
  });
  const busy = !window.nisyro || startChat.isPending;
  const create = (
    <Button disabled={busy} onClick={() => startChat.mutate(i18nT(newSitePrompt))} variant="accent">
      <PlusIcon />
      {i18nT('deploy.create_new_website')}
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
            <h1 className="min-w-0 truncate text-ui-large-title font-normal">
              {i18nT('deploy.website')}
            </h1>
            <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
              <Button onClick={openSettings} variant="secondary">
                {i18nT('deploy.platform_credentials')}
              </Button>
              {hasSites && create}
            </div>
          </header>
          {sites.data && !hasSites && (
            <p className="text-ui-body text-ink-2">{i18nT('deploy.from_an_idea_to')}</p>
          )}
          {hasSites && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <SegmentedControl
                aria-label={i18nT('deploy.website_status')}
                labels={{
                  all: i18nT('deploy.all'),
                  published: i18nT('deploy.published'),
                  unpublished: i18nT('deploy.unpublished'),
                }}
                onChange={setFilter}
                options={filters}
                value={filter}
              />
              <SegmentedControl
                aria-label={i18nT('deploy.website_layout')}
                compact
                icons={{ list: ListBulletIcon, grid: Squares2X2Icon }}
                labels={{ list: i18nT('deploy.list'), grid: i18nT('deploy.grid') }}
                onChange={(layout) => useSitePreferences.setState({ layout })}
                options={siteLayouts}
                value={layout}
              />
            </div>
          )}
        </div>
        {!configured && (
          <p className="text-ui-callout text-ink-2">{i18nT('deploy.no_credentials_have_been')}</p>
        )}
        {sites.data && !hasSites && examples}
        <SiteList
          activeSiteId={target.siteId}
          empty={
            <EmptyState
              action={create}
              className="mt-6 flex-1 rounded-card shadow-hairline in-data-wallpaper:backdrop-filter-(--wallpaper-filter)"
              title={i18nT('deploy.no_site_yet')}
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
