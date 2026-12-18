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
import { dateFormat, hostOf, shownAccess, siteAddress } from './site-links';
import { SiteThumbnail } from './SiteThumbnail';

const toneOf = {
  active: 'green',
  certificate: 'orange',
  pending: 'orange',
  failed: 'red',
} as const;

type ShownDomain = { domain: string; state: keyof typeof domainStateLabels };

function registryDomains(site: DeployedSite): ShownDomain[] {
  return [
    ...(site.customDomain ? [{ domain: site.customDomain, state: 'active' as const }] : []),
    ...site.pendingDomains.filter((entry) => entry.domain !== site.customDomain),
  ];
}

function SiteDomains({
  site,
  live,
  error,
}: {
  site: DeployedSite;
  live?: DomainBinding[];
  error?: string;
}) {
  const offline = Boolean(site.unpublishedAt);
  const shown = live ?? registryDomains(site);
  if (offline)
    return site.unpublishedDomains.length ? (
      <span className="wrap-anywhere">恢复上线时重新绑定 {site.unpublishedDomains.join('、')}</span>
    ) : null;
  if (!shown.length && !error) return null;
  return (
    <div className="grid min-w-0 gap-1.5">
      {shown.length > 0 && (
        <ul className="grid min-w-0 gap-1.5 text-ui-callout">
          {shown.map((entry) => (
            <li className="flex min-w-0 items-center gap-2" key={entry.domain}>
              <span className="min-w-0 truncate text-ink" title={entry.domain}>
                {entry.domain}
              </span>
              <StatusPill
                className="shrink-0 whitespace-nowrap"
                size="sm"
                tone={toneOf[entry.state]}
              >
                {domainStateLabels[entry.state]}
              </StatusPill>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="text-ui-subhead text-ink-2">域名查询失败，{error}</p>}
    </div>
  );
}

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
          <DialogTitle>网站分析</DialogTitle>
          <DialogClose aria-label="关闭" />
        </DialogHeader>
        <DialogDescription className="truncate">
          {siteTitle(site)} · {providerNames[site.provider]}
        </DialogDescription>
        <SettingsGroup title="最近一次发布">
          <DetailRow label="文件数量">{state.fileCount} 个</DetailRow>
          <DetailRow label="总大小">{formatBytes(state.totalBytes) ?? '0 B'}</DetailRow>
          {state.findings.length > 0 && (
            <DetailRow label="疑似敏感内容">
              <span className="text-warning">{state.findings.length} 处</span>
            </DetailRow>
          )}
          <DetailRow label="发布时间">{dateFormat.format(new Date(state.deployedAt))}</DetailRow>
          {site.unpublishedAt && (
            <DetailRow label="撤销时间">
              {dateFormat.format(new Date(site.unpublishedAt))}
            </DetailRow>
          )}
        </SettingsGroup>
        <DialogFooter>
          <Button onClick={onClose} variant="secondary">
            关闭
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
  const platform = providerNames[site.provider];
  const parsed = siteTitleInput.safeParse(name);
  const changed = parsed.success && parsed.data !== title;
  const rename = useMutation({
    mutationFn: (next: string) => deployClient.rename({ id: site.id, title: next }),
    onSuccess: async () => {
      await cache.invalidateQueries({ queryKey: sitesKey });
      showToast({ variant: 'success', title: '已保存站点设置' });
      onClose();
    },
  });
  const live = useDomainStatus(site, { always: true });
  const busy = rename.isPending || confirming;
  const access = shownAccess(site);
  const state = site.lastState;
  const size = formatBytes(state.totalBytes);
  const findings = state.findings.length;
  return (
    <>
      <Dialog onOpenChange={(open) => !open && !busy && onClose()} open>
        <DialogContent className="flex flex-col overflow-hidden" size="xl">
          <DialogHeader>
            <DialogTitle>站点设置</DialogTitle>
            <DialogClose aria-label="关闭" disabled={busy} />
          </DialogHeader>
          <DialogDescription className="sr-only">
            修改「{title}」的名称、域名和发布状态。
          </DialogDescription>
          <div className="-mx-6 mt-5 min-h-0 flex-1 overflow-y-auto px-6">
            <div className="grid gap-2 rounded-card bg-inset p-3">
              <div className="flex min-w-0 items-center gap-4">
                <SiteThumbnail className="w-36" site={site} />
                <div className="grid min-w-0 flex-1 gap-1">
                  <span className="min-w-0 truncate text-ui-title-3 text-ink">{title}</span>
                  <span className="min-w-0 truncate text-ui-body text-ink-2">
                    {siteAddress(site)}
                  </span>
                  {offline && <span className="text-ui-callout text-warning">已撤销发布</span>}
                </div>
                {unpublishable(site.provider) && (
                  <Button disabled={busy} onClick={() => setConfirming(true)} variant="secondary">
                    {offline ? '恢复上线' : '撤销发布'}
                  </Button>
                )}
              </div>
            </div>
            <SettingsGroup title="通用">
              <SettingsRow
                label={
                  <span>
                    站点名称 <HelpHint text="仅修改 Delion Bot 中的显示名称。" />
                  </span>
                }
              >
                <div className="grid gap-1">
                  <div className="relative">
                    <Input
                      aria-invalid={!parsed.success || undefined}
                      aria-label="站点名称"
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
                  {!parsed.success && <ErrorText>{parsed.error.issues[0]?.message}</ErrorText>}
                </div>
              </SettingsRow>
              <SettingsRow label="默认域名">
                <Input aria-label="默认域名" readOnly value={hostOf(site.url)} />
              </SettingsRow>
              {(!offline || site.unpublishedDomains.length > 0) && (
                <SettingsRow
                  fitControl
                  hint={
                    <SiteDomains
                      error={live.error ? errorMessage(live.error) : undefined}
                      live={live.data}
                      site={site}
                    />
                  }
                  label="自定义域名"
                >
                  {!offline && (
                    <Button disabled={busy} onClick={onDomains} variant="secondary">
                      添加域名
                    </Button>
                  )}
                </SettingsRow>
              )}
            </SettingsGroup>
            <SettingsGroup title="详情">
              <DetailRow label="平台">
                {platform} · {site.name}
              </DetailRow>
              {access && !offline && (
                <DetailRow label="访问范围">
                  {access.label} <HelpHint text={access.note} />
                </DetailRow>
              )}
              <DetailRow label="最近部署">
                {dateFormat.format(new Date(state.deployedAt))} · {state.fileCount} 个文件
                {size ? ` · ${size}` : ''}
              </DetailRow>
              {findings > 0 && (
                <DetailRow label="发布检查">
                  <span className="text-warning">发现 {findings} 处疑似敏感内容</span>
                </DetailRow>
              )}
              <DetailRow label="目录">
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
              删除
            </Button>
            <Button disabled={busy} onClick={onClose} variant="secondary">
              取消
            </Button>
            <Button
              variant="accent"
              disabled={!changed || busy}
              onClick={() => parsed.success && rename.mutate(parsed.data)}
            >
              {rename.isPending ? '正在保存…' : '保存'}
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
    : (live ?? registryDomains(site)).map(({ domain }) => domain);
  const affectedDomains =
    site.provider === 'cloudflare' && domains.length
      ? `，并${offline ? '重新绑定' : '解绑'} ${domains.join('、')}`
      : '';
  return (
    <ConfirmDialog
      busy={toggle.isPending}
      confirmLabel={offline ? '恢复上线' : '撤销发布'}
      description={
        <span className="wrap-anywhere">
          {providerNames[site.provider]} 将{offline ? '恢复' : '暂停'}对「{siteTitle(site)}」的访问
          {affectedDomains}。{!offline && '文件和设置会保留，可随时恢复上线。'}
        </span>
      }
      destructive={!offline}
      error={toggle.error ? errorMessage(toggle.error) : null}
      onConfirm={() => toggle.mutate()}
      onOpenChange={(open) => !open && !toggle.isPending && onClose()}
      open
      title={offline ? '恢复上线？' : '撤销发布？'}
    />
  );
}
