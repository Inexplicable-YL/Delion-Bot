import { t as i18nT } from '../../../core/protocol/i18n';
import { useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { PencilIcon } from '@heroicons/react/24/outline';
import { errorMessage } from '../../../core/protocol/contract';
import { ErrorText } from '../../../ui/Alert';
import { Button } from '../../../ui/Button';
import { cn } from '../../../ui/cn';
import {
  ConfirmDialog,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../../ui/Dialog';
import { formatBytes } from '../../../ui/format-bytes';
import { Input } from '../../../ui/Input';
import { StatusPill } from '../../../ui/StatusPill';
import { showToast } from '../../../ui/Toast';
import {
  domainStateLabels,
  providerNames,
  siteTitle,
  siteTitleInput,
  unpublishable,
  type DeployedSite,
  type DomainBinding,
} from '../contract';
import { deployClient, sitesKey, useDomainStatus } from './client';
import { HelpHint } from './DialogHelp';
import { dateFormat, shownAccess, siteAddress } from './site-links';
import { SiteThumbnail } from './SiteThumbnail';

const domainTone = {
  active: 'green',
  certificate: 'orange',
  pending: 'orange',
  failed: 'red',
} as const;

function SettingsGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={`site-settings-${title}`} className="mt-6 grid gap-2">
      <h3 className="px-1 text-ui-headline text-ink" id={`site-settings-${title}`}>
        {title}
      </h3>
      <div className="grid divide-y divide-line rounded-card bg-inset px-4">{children}</div>
    </section>
  );
}

function SettingsRow({
  fitControl,
  label,
  hint,
  children,
}: {
  fitControl?: boolean;
  label: ReactNode;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        'grid min-w-0 items-center gap-4 py-3',
        fitControl ? 'grid-cols-[minmax(0,1fr)_auto]' : 'grid-cols-[minmax(0,2fr)_minmax(0,3fr)]',
      )}
    >
      <div className="grid min-w-0 gap-0.5">
        <span className="text-ui-body text-ink">{label}</span>
        {hint && <div className="text-ui-subhead text-ink-2">{hint}</div>}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-baseline gap-4 py-2.5 text-ui-callout">
      <span className="text-ink-2">{label}</span>
      <span className="min-w-0 text-ink">{children}</span>
    </div>
  );
}

export function SiteAnalysisDialog({ site, onClose }: { site: DeployedSite; onClose: () => void }) {
  const state = site.lastState;
  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{i18nT('deploy.website_analysis')}</DialogTitle>
          <DialogClose aria-label={i18nT('deploy.close')} />
        </DialogHeader>
        <DialogDescription className="truncate">
          {siteTitle(site)} · {i18nT(providerNames[site.provider])}
        </DialogDescription>
        <SettingsGroup title={i18nT('deploy.last_published_2')}>
          <DetailRow label={i18nT('deploy.number_of_files')}>
            {state.fileCount} {i18nT('deploy.a')}
          </DetailRow>
          <DetailRow label={i18nT('deploy.total_size')}>
            {formatBytes(state.totalBytes) ?? '0 B'}
          </DetailRow>
          {state.findings.length > 0 && (
            <DetailRow label={i18nT('deploy.suspected_sensitive_content')}>
              <span className="text-warning">
                {state.findings.length} {i18nT('deploy.at')}
              </span>
            </DetailRow>
          )}
          <DetailRow label={i18nT('deploy.release_time')}>
            {dateFormat.format(new Date(state.deployedAt))}
          </DetailRow>
          {site.unpublishedAt && (
            <DetailRow label={i18nT('deploy.undo_time')}>
              {dateFormat.format(new Date(site.unpublishedAt))}
            </DetailRow>
          )}
        </SettingsGroup>
        <DialogFooter>
          <Button onClick={onClose} variant="secondary">
            {i18nT('deploy.close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function SiteSettingsDialog({
  site,
  onClose,
  onDomains,
  onRemove,
}: {
  site: DeployedSite;
  onClose: () => void;
  onDomains: () => void;
  onRemove: () => void;
}) {
  const cache = useQueryClient();
  const title = siteTitle(site);
  const [name, setName] = useState(title);
  const [confirming, setConfirming] = useState(false);
  const offline = Boolean(site.unpublishedAt);
  const platform = i18nT(providerNames[site.provider]);
  const parsed = siteTitleInput.safeParse(name);
  const changed = parsed.success && parsed.data !== title;
  const rename = useMutation({
    mutationFn: (next: string) => deployClient.rename({ id: site.id, title: next }),
    onSuccess: async () => {
      await cache.invalidateQueries({ queryKey: sitesKey });
      showToast({ variant: 'success', title: i18nT('deploy.site_settings_saved') });
      onClose();
    },
  });
  const live = useDomainStatus(site, { always: true });
  const busy = rename.isPending || confirming;
  const access = shownAccess(site);
  const state = site.lastState;
  const bindings = site.pendingDomains.length ? site.pendingDomains : live.data;
  const latestDomain = state.customDomains?.at(-1);
  const binding = site.customDomain
    ? { domain: site.customDomain, state: 'active' as const }
    : (bindings?.find(({ domain }) => domain === latestDomain) ?? bindings?.at(-1));
  const size = formatBytes(state.totalBytes);
  const findings = state.findings.length;
  return (
    <>
      <Dialog onOpenChange={(open) => !open && !busy && onClose()} open>
        <DialogContent className="flex flex-col overflow-hidden" size="xl">
          <DialogHeader>
            <DialogTitle>{i18nT('deploy.site_settings')}</DialogTitle>
            <DialogClose aria-label={i18nT('deploy.close')} disabled={busy} />
          </DialogHeader>
          <DialogDescription className="sr-only">
            {i18nT('deploy.modify')}
            {title}
            {i18nT('deploy.name_domain_name_and')}
          </DialogDescription>
          <div className="-mx-6 mt-5 min-h-0 flex-1 overflow-y-auto px-6">
            <div className="grid gap-2 rounded-card bg-inset p-3">
              <div className="flex min-w-0 items-center gap-4">
                <SiteThumbnail className="w-36" site={site} />
                <div className="grid min-w-0 flex-1 gap-1">
                  <span className="min-w-0 truncate text-ui-title-3 text-ink">{title}</span>
                  {(offline || !binding) && (
                    <span className="min-w-0 truncate text-ui-body text-ink-2">
                      {offline ? i18nT('deploy.released') : siteAddress(site)}
                    </span>
                  )}
                </div>
                {unpublishable(site.provider) && (
                  <Button disabled={busy} onClick={() => setConfirming(true)} variant="secondary">
                    {offline ? i18nT('deploy.back_online') : i18nT('deploy.unpublish')}
                  </Button>
                )}
              </div>
            </div>
            <SettingsGroup title={i18nT('deploy.universal')}>
              <SettingsRow
                label={
                  <span>
                    {i18nT('deploy.site_name')}
                    <HelpHint text={i18nT('deploy.only_the_display_name')} />
                  </span>
                }
              >
                <div className="grid gap-1">
                  <div className="relative">
                    <Input
                      aria-invalid={!parsed.success || undefined}
                      aria-label={i18nT('deploy.site_name')}
                      className="pr-8"
                      disabled={busy}
                      maxLength={80}
                      onChange={(event) => setName(event.currentTarget.value)}
                      value={name}
                    />
                    <PencilIcon
                      aria-hidden
                      className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-ink-2"
                    />
                  </div>
                  {!parsed.success && (
                    <ErrorText>{i18nT(parsed.error.issues[0]?.message ?? '')}</ErrorText>
                  )}
                </div>
              </SettingsRow>
              {!offline && (
                <SettingsRow
                  fitControl
                  label={
                    <span className="flex flex-wrap items-center gap-2">
                      {i18nT('deploy.custom_domain_name')}

                      {binding && (
                        <StatusPill size="sm" tone={domainTone[binding.state]}>
                          {binding.state === 'active'
                            ? i18nT('deploy.bound')
                            : i18nT(domainStateLabels[binding.state])}
                        </StatusPill>
                      )}
                    </span>
                  }
                  hint={
                    (binding || live.error) && (
                      <>
                        {binding && <p className="wrap-anywhere">{binding.domain}</p>}
                        {live.error && (
                          <p>
                            {i18nT('deploy.domain_name_query_failed')}
                            {errorMessage(live.error)}
                          </p>
                        )}
                      </>
                    )
                  }
                >
                  <Button disabled={busy} onClick={onDomains} variant="secondary">
                    {i18nT('deploy.add_domain_name')}
                  </Button>
                </SettingsRow>
              )}
            </SettingsGroup>
            <SettingsGroup title={i18nT('deploy.details')}>
              <DetailRow label={i18nT('deploy.platform')}>
                {platform} · {site.name}
              </DetailRow>
              {access && !offline && (
                <DetailRow label={i18nT('deploy.access_scope')}>
                  {i18nT(access.label)} <HelpHint text={access.note} />
                </DetailRow>
              )}
              <DetailRow label={i18nT('deploy.recently_deployed')}>
                {dateFormat.format(new Date(state.deployedAt))} · {state.fileCount}
                {i18nT('deploy.files_2')}
                {size ? ` · ${size}` : ''}
              </DetailRow>
              {findings > 0 && (
                <DetailRow label={i18nT('deploy.release_check')}>
                  <span className="text-warning">
                    {i18nT('deploy.discover')} {findings}{' '}
                    {i18nT('deploy.suspected_to_be_sensitive')}
                  </span>
                </DetailRow>
              )}
              <DetailRow label={i18nT('deploy.directory')}>
                <span className="block truncate text-ink-2" title={site.workspaceDir}>
                  {site.workspaceDir}
                </span>
              </DetailRow>
            </SettingsGroup>
            {rename.error && <ErrorText className="mt-3">{errorMessage(rename.error)}</ErrorText>}
          </div>
          <DialogFooter className="mt-6">
            <Button
              className="mr-auto text-danger hover:text-danger"
              disabled={busy}
              onClick={onRemove}
              variant="ghost"
            >
              {i18nT('deploy.delete')}
            </Button>
            <Button disabled={busy} onClick={onClose} variant="secondary">
              {i18nT('deploy.cancel')}
            </Button>
            <Button
              variant="accent"
              disabled={!changed || busy}
              onClick={() => parsed.success && rename.mutate(parsed.data)}
            >
              {rename.isPending ? i18nT('deploy.saving') : i18nT('deploy.save')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {confirming && (
        <PublicationDialog site={site} live={live.data} onClose={() => setConfirming(false)} />
      )}
    </>
  );
}

export function PublicationDialog({
  site,
  live,
  onClose,
}: {
  site: DeployedSite;
  live?: DomainBinding[];
  onClose: () => void;
}) {
  const cache = useQueryClient();
  const offline = Boolean(site.unpublishedAt);
  const refresh = () => cache.invalidateQueries({ queryKey: sitesKey });
  const toggle = useMutation({
    mutationFn: async (): Promise<{ message: string; warning?: string }> =>
      offline ? deployClient.republish(site.id) : deployClient.unpublish(site.id),
    onSuccess: async ({ message, warning }) => {
      await refresh();
      showToast(
        warning
          ? { variant: 'error', title: message, description: warning }
          : { variant: 'success', title: message },
      );
      onClose();
    },
    onError: () => void refresh(),
  });
  const domains = offline
    ? site.unpublishedDomains
    : (live?.map(({ domain }) => domain) ?? [
        ...new Set([
          ...(site.lastState.customDomains ?? []),
          ...(site.customDomain ? [site.customDomain] : []),
          ...site.pendingDomains.map(({ domain }) => domain),
        ]),
      ]);

  const affectedDomains =
    site.provider === 'cloudflare' && domains.length
      ? i18nT('deploy.and_2', {
          value0: offline ? i18nT('deploy.rebind') : i18nT('deploy.unbundle'),
          value1: domains.join('、'),
        })
      : '';
  return (
    <ConfirmDialog
      busy={toggle.isPending}
      confirmLabel={offline ? i18nT('deploy.back_online') : i18nT('deploy.unpublish')}
      description={
        <span className="wrap-anywhere">
          {i18nT(providerNames[site.provider])} {i18nT('deploy.will')}
          {offline ? i18nT('deploy.restore') : i18nT('deploy.pause')}
          {i18nT('deploy.to')}
          {siteTitle(site)}
          {i18nT('deploy.visit')}
          {affectedDomains}。{!offline && i18nT('deploy.files_and_settings_are')}
        </span>
      }
      destructive={!offline}
      error={toggle.error ? errorMessage(toggle.error) : null}
      onConfirm={() => toggle.mutate()}
      onOpenChange={(open) => !open && !toggle.isPending && onClose()}
      open
      title={offline ? i18nT('deploy.back_online_2') : i18nT('deploy.unpublish_2')}
    />
  );
}
