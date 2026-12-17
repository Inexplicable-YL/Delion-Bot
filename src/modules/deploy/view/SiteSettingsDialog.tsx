import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { errorMessage } from '../../../core/protocol/contract';
import { ErrorText } from '../../../ui/Alert';
import { Button } from '../../../ui/Button';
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
import { Field } from '../../../ui/Field';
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
  type SiteProvider,
} from '../contract';
import { deployClient, sitesKey } from './client';
import { dateFormat, hostOf, shownAccess, siteAddress } from './site-links';
import { SiteThumbnail } from './SiteThumbnail';

function offlineEffect(provider: SiteProvider, title: string, domains: string[]) {
  const unbound = domains.length ? `，并解绑自定义域名 ${domains.join('、')}` : '';
  if (provider === 'cloudflare')
    return `Cloudflare 会关掉「${title}」的 workers.dev 地址${unbound}，访客将打不开它。`;
  if (provider === 'netlify') return `Netlify 会停用「${title}」，访客将打不开它。`;
  return `Vercel 会暂停「${title}」，访客打开时会看到 503 错误，暂停期间也不能更新。`;
}

function SiteDomains({ site }: { site: DeployedSite }) {
  const waiting = site.pendingDomains.filter((entry) => entry.domain !== site.customDomain);
  if (!site.customDomain && !waiting.length)
    return <p className="text-ui-callout text-ink-2">还没有绑定自定义域名。</p>;
  return (
    <ul className="grid gap-1 text-ui-callout">
      {site.customDomain && (
        <li className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate text-ink">{site.customDomain}</span>
          <StatusPill size="sm" tone="green">
            {domainStateLabels.active}
          </StatusPill>
        </li>
      )}
      {waiting.map((entry) => (
        <li className="flex min-w-0 items-center gap-2" key={entry.domain}>
          <span className="min-w-0 truncate text-ink">{entry.domain}</span>
          <StatusPill size="sm" tone="orange">
            {domainStateLabels[entry.state]}
          </StatusPill>
        </li>
      ))}
    </ul>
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
    mutationFn: () => (offline ? deployClient.republish(site.id) : deployClient.unpublish(site.id)),
    onSuccess: async (result) => {
      await refresh();
      showToast({ variant: 'success', title: result.message });
      setConfirming(false);
    },
  });
  const busy = rename.isPending || toggle.isPending;
  const access = shownAccess(site);
  const state = site.lastState;
  const size = formatBytes(state.totalBytes);
  const domains = [site.customDomain, ...site.pendingDomains.map((entry) => entry.domain)].filter(
    (domain): domain is string => Boolean(domain),
  );
  return (
    <>
      <Dialog onOpenChange={(open) => !open && !busy && onClose()} open>
        <DialogContent size="lg">
          <DialogHeader>
            <DialogTitle>站点设置</DialogTitle>
            <DialogClose aria-label="关闭" disabled={busy} />
          </DialogHeader>
          <DialogDescription className="sr-only">
            修改「{title}」的名称、域名和发布状态。
          </DialogDescription>
          <div className="mt-3 grid gap-2 rounded-card bg-inset p-3">
            <div className="flex min-w-0 items-center gap-3">
              <SiteThumbnail className="w-24" site={site} />
              <div className="grid min-w-0 flex-1 gap-0.5">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span className="min-w-0 truncate text-ui-headline text-ink">{title}</span>
                  {offline && (
                    <StatusPill size="sm" tone="orange">
                      已撤销发布
                    </StatusPill>
                  )}
                </div>
                <span className="min-w-0 truncate text-ui-callout text-ink-2">
                  {hostOf(siteAddress(site))}
                </span>
              </div>
              <Button
                disabled={busy || Boolean(refusal)}
                onClick={() => setConfirming(true)}
                size="sm"
                variant="secondary"
              >
                {offline ? '恢复上线' : '撤销发布'}
              </Button>
            </div>
            {refusal && <p className="text-ui-subhead text-ink-2">{refusal}</p>}
            {offline && (
              <p className="text-ui-subhead text-ink-2">
                访客现在打不开这个网站。恢复上线前不能更新、分享或绑定域名。
              </p>
            )}
          </div>
          <section aria-label="通用" className="mt-4 grid gap-4">
            <h3 className="text-ui-subhead text-ink-2">通用</h3>
            <Field
              error={parsed.success ? undefined : parsed.error.issues[0]?.message}
              hint={`只改 Delion Bot 里显示的名字。网址和 ${platform} 上的项目名 ${site.name} 不变。`}
              label="站点名称"
            >
              <Input
                disabled={busy}
                maxLength={80}
                onChange={(event) => setName(event.currentTarget.value)}
                value={name}
              />
            </Field>
            <Field hint={`${platform} 分配的地址，不能修改。`} label="域名">
              <Input readOnly value={hostOf(site.url)} />
            </Field>
            <div className="grid gap-2 text-ui-body">
              <div className="flex items-center justify-between gap-2">
                <span>自定义域名</span>
                <Button
                  disabled={busy || offline}
                  onClick={onDomains}
                  size="sm"
                  variant="secondary"
                >
                  添加域名
                </Button>
              </div>
              <SiteDomains site={site} />
              {offline && (
                <p className="text-ui-subhead text-ink-2">恢复上线后才能添加或查看域名。</p>
              )}
            </div>
          </section>
          <section aria-label="详情" className="mt-4 grid gap-2">
            <h3 className="text-ui-subhead text-ink-2">详情</h3>
            <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-ui-callout">
              <dt className="text-ink-2">平台</dt>
              <dd className="min-w-0 text-ink">{platform}</dd>
              {access && !offline && (
                <>
                  <dt className="text-ink-2">谁能打开</dt>
                  <dd className="min-w-0 text-ink-2">{access.note}</dd>
                </>
              )}
              <dt className="text-ink-2">最近部署</dt>
              <dd className="min-w-0 text-ink">
                {dateFormat.format(new Date(state.deployedAt))} · {state.fileCount} 个文件
                {size ? ` · ${size}` : ''}
              </dd>
              <dt className="text-ink-2">目录</dt>
              <dd className="min-w-0 truncate text-ink-2" title={site.workspaceDir}>
                {site.workspaceDir}
              </dd>
            </dl>
          </section>
          {rename.error && <ErrorText className="mt-3">{errorMessage(rename.error)}</ErrorText>}
          <DialogFooter>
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
              disabled={!changed || busy}
              onClick={() => parsed.success && rename.mutate(parsed.data)}
              variant="accent"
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
