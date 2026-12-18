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
  unpublishRefusal,
  type DeployedSite,
  type DomainBinding,
  type SiteProvider,
} from '../contract';
import { deployClient, sitesKey, useDomainStatus } from './client';
import { dateFormat, hostOf, shownAccess, siteAddress } from './site-links';
import { SiteThumbnail } from './SiteThumbnail';

function offlineEffect(provider: SiteProvider, title: string, domains: string[]) {
  const unbound = domains.length ? `，并解绑自定义域名 ${domains.join('、')}` : '';
  if (provider === 'cloudflare')
    return `Cloudflare 会关掉「${title}」的 workers.dev 地址${unbound}，访客将打不开它。`;
  if (provider === 'netlify') return `Netlify 会停用「${title}」，访客将打不开它。`;
  return `Vercel 会暂停「${title}」，访客打开时会看到 503 错误，暂停期间也不能更新。`;
}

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
    return (
      <p className="text-ui-subhead text-ink-3">
        {site.provider === 'cloudflare' && site.unpublishedDomains.length
          ? `恢复上线时会重新绑定 ${site.unpublishedDomains.join('、')}。`
          : '恢复上线后才能查看或添加域名。'}
      </p>
    );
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
      {error && (
        <p className="text-ui-subhead text-ink-3">
          没能从 {providerNames[site.provider]} 读到最新的绑定情况：{error}
        </p>
      )}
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
  label: string;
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
        {hint && <span className="text-ui-subhead text-ink-3">{hint}</span>}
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
  const refusal = unpublishRefusal(site.provider);
  const platform = providerNames[site.provider];
  const parsed = siteTitleInput.safeParse(name);
  const changed = parsed.success && parsed.data !== title;
  const refresh = () => cache.invalidateQueries({ queryKey: sitesKey });
  const rename = useMutation({
    mutationFn: (next: string) => deployClient.rename({ id: site.id, title: next }),
    onSuccess: async () => {
      await refresh();
      showToast({ variant: 'success', title: '已保存站点设置' });
      onClose();
    },
  });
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
      setConfirming(false);
    },
    onError: () => void refresh(),
  });
  const live = useDomainStatus(site, { always: true });
  const busy = rename.isPending || toggle.isPending;
  const access = shownAccess(site);
  const state = site.lastState;
  const size = formatBytes(state.totalBytes);
  const domains = site.unpublishedAt
    ? site.unpublishedDomains
    : (live.data ?? registryDomains(site)).map(({ domain }) => domain);
  const findings = state.findings.length;
  return (
    <>
      <Dialog onOpenChange={(open) => !open && !busy && onClose()} open>
        <DialogContent className="flex flex-col overflow-hidden" size="xl">
          <DialogHeader>
            <DialogTitle className="text-ui-title-1">站点设置</DialogTitle>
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
                  <span className="min-w-0 truncate text-ui-body text-ink-3">
                    {siteAddress(site)}
                  </span>
                  {offline && <span className="text-ui-callout text-warning">已撤销发布</span>}
                </div>
                <Button
                  className="rounded-control bg-hover-strong text-ink hover:bg-hover-strong hover:text-ink"
                  disabled={busy || Boolean(refusal)}
                  onClick={() => setConfirming(true)}
                  variant="ghost"
                >
                  {offline ? '恢复上线' : '撤销发布'}
                </Button>
              </div>
              {refusal && <p className="px-1 text-ui-subhead text-ink-3">{refusal}</p>}
              {offline && (
                <p className="px-1 text-ui-subhead text-ink-3">
                  访客现在打不开这个网站。恢复上线前不能更新、分享或绑定域名。
                </p>
              )}
            </div>
            <SettingsGroup title="通用">
              <SettingsRow hint="只改 Delion Bot 里显示的名字" label="站点名称">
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
                      className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-ink-3"
                    />
                  </div>
                  {!parsed.success && <ErrorText>{parsed.error.issues[0]?.message}</ErrorText>}
                </div>
              </SettingsRow>
              <SettingsRow hint="站点访问地址" label="域名">
                <Input aria-label="域名" readOnly value={hostOf(site.url)} />
              </SettingsRow>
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
                <Button
                  className="rounded-control bg-hover-strong text-ink hover:bg-hover-strong hover:text-ink"
                  disabled={busy || offline}
                  onClick={onDomains}
                  variant="ghost"
                >
                  添加域名
                </Button>
              </SettingsRow>
            </SettingsGroup>
            <SettingsGroup title="详情">
              <DetailRow label="平台">
                {platform} · {site.name}
              </DetailRow>
              {access && !offline && <DetailRow label="谁能打开">{access.note}</DetailRow>}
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
              className="mr-auto rounded-control bg-danger-tint text-danger hover:bg-danger-tint hover:text-danger hover:brightness-95"
              disabled={busy}
              onClick={onRemove}
              variant="ghost"
            >
              删除
            </Button>
            <Button
              className="rounded-control bg-hover text-ink hover:bg-hover-strong hover:text-ink"
              disabled={busy}
              onClick={onClose}
              variant="ghost"
            >
              取消
            </Button>
            <Button
              className="rounded-control"
              disabled={!changed || busy}
              onClick={() => parsed.success && rename.mutate(parsed.data)}
            >
              {rename.isPending ? '正在保存…' : '保存'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        busy={toggle.isPending}
        confirmLabel={offline ? '恢复上线' : '撤销发布'}
        description={
          offline
            ? `${platform} 会重新上线「${title}」${site.provider === 'cloudflare' && domains.length ? `，并重新绑定 ${domains.join('、')}` : ''}，访客又能打开它。平台可能要过几分钟才能打开。`
            : `${offlineEffect(site.provider, title, domains)}网站文件和设置都留在 ${platform} 上，可以随时在这里恢复上线。`
        }
        destructive={!offline}
        error={toggle.error ? errorMessage(toggle.error) : null}
        onConfirm={() => toggle.mutate()}
        onOpenChange={(open) => {
          if (open || toggle.isPending) return;
          setConfirming(false);
          toggle.reset();
        }}
        open={confirming}
        title={offline ? '恢复上线这个网站？' : '撤销发布这个网站？'}
      />
    </>
  );
}
