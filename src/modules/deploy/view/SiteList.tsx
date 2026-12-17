import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowUpRightIcon,
  ChartBarIcon,
  ChevronDownIcon,
  Cog6ToothIcon,
  GlobeAltIcon,
  PencilSquareIcon,
  ArrowPathIcon,
} from '@heroicons/react/24/outline';
import type { Navigate } from '../../../app/module';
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../../../ui/DropdownMenu';
import { EmptyState } from '../../../ui/EmptyState';
import { formatBytes } from '../../../ui/format-bytes';
import { StatusPill } from '../../../ui/StatusPill';
import { showToast } from '../../../ui/Toast';
import { useNow } from '../../../ui/use-now';
import { domainStateLabels, providerNames, siteTitle, type DeployedSite } from '../contract';
import { deployClient, sitesKey, useCredentialStatus, useSites } from './client';
import { DomainDialog } from './DomainDialog';
import { editSite } from './site-chat';
import {
  copyLink,
  dateFormat,
  hostOf,
  openPreview,
  previewOnly,
  shownAccess,
  siteAddress,
  updatedLabel,
  visitorDataNote,
} from './site-links';
import { SiteSettingsDialog } from './SiteSettingsDialog';
import { SiteThumbnail } from './SiteThumbnail';

function matches(site: DeployedSite, query: string) {
  const term = query.trim().toLocaleLowerCase();
  return (
    !term ||
    [
      siteTitle(site),
      site.name,
      site.url,
      site.customDomain ?? '',
      ...site.pendingDomains.map((entry) => entry.domain),
    ].some((value) => value.toLocaleLowerCase().includes(term))
  );
}

type SiteSort = 'modified' | 'name' | 'size';

const siteOrder: Record<SiteSort, (a: DeployedSite, b: DeployedSite) => number> = {
  modified: (a, b) => b.updatedAt.localeCompare(a.updatedAt),
  name: (a, b) => siteTitle(a).localeCompare(siteTitle(b), 'zh-CN', { numeric: true }),
  size: (a, b) => b.lastState.totalBytes - a.lastState.totalBytes,
};

export function SiteList({
  empty,
  query = '',
  sort = 'modified',
  onOpenSettings,
  navigate,
}: {
  empty?: ReactNode;
  query?: string;
  sort?: SiteSort;
  onOpenSettings?: () => void;
  navigate?: Navigate;
}) {
  const sites = useSites();
  const now = useNow(60_000);
  const [updating, setUpdating] = useState<DeployedSite | null>(null);
  const [removing, setRemoving] = useState<DeployedSite | null>(null);
  const [domains, setDomains] = useState<DeployedSite | null>(null);
  const [settingsId, setSettingsId] = useState<string | null>(null);
  const edit = useMutation({
    mutationFn: (site: DeployedSite) => (navigate ? editSite(navigate, site) : Promise.resolve()),
    onError: (error) =>
      showToast({ variant: 'error', title: '没能打开对话', description: errorMessage(error) }),
  });
  if (sites.error) return <ErrorText>{errorMessage(sites.error)}</ErrorText>;
  if (!sites.data) return null;
  if (!sites.data.length)
    return (
      empty ?? (
        <EmptyState
          description="让 Agent 把一个含 index.html 的目录发布到网站后，会显示在这里。"
          icon={GlobeAltIcon}
          title="还没有发布过网站"
        />
      )
    );
  const shown = sites.data.filter((site) => matches(site, query)).toSorted(siteOrder[sort]);
  if (!shown.length)
    return (
      <EmptyState
        description={`共 ${sites.data.length} 个网站，换个关键词试试。`}
        icon={GlobeAltIcon}
        title="没有符合条件的网站"
      />
    );
  const settings = settingsId ? sites.data.find((site) => site.id === settingsId) : undefined;
  return (
    <>
      <div className="min-w-0 overflow-hidden rounded-card bg-surface shadow-hairline in-data-wallpaper:wallpaper-panel">
        <div
          aria-hidden
          className="hidden grid-cols-[minmax(0,1fr)_6rem_9rem] gap-4 border-b border-line px-4 py-2 text-ui-subhead text-ink-2 @md:grid"
        >
          <span>网站</span>
          <span>7日访客</span>
          <span className="invisible">分享 管理</span>
        </div>
        <ul aria-label="已发布的网站" className="divide-y divide-line">
          {shown.map((site) => (
            <SiteRow
              editing={edit.isPending}
              key={site.id}
              now={now}
              onAnalytics={navigate && (() => navigate({ page: 'sites', siteId: site.id }))}
              onEdit={navigate && (() => edit.mutate(site))}
              onSettings={() => setSettingsId(site.id)}
              onUpdate={() => setUpdating(site)}
              site={site}
            />
          ))}
        </ul>
      </div>
      {settings && (
        <SiteSettingsDialog
          onClose={() => setSettingsId(null)}
          onDomains={() => setDomains(settings)}
          onRemove={() => setRemoving(settings)}
          site={settings}
        />
      )}
      {updating && (
        <RedeployDialog
          onClose={() => setUpdating(null)}
          onOpenSettings={onOpenSettings}
          site={updating}
        />
      )}
      {removing && (
        <RemoveDialog
          onClose={() => setRemoving(null)}
          onRemoved={() => setSettingsId(null)}
          site={removing}
        />
      )}
      {domains && <DomainDialog onClose={() => setDomains(null)} site={domains} />}
    </>
  );
}

function OpenInBrowser({ site }: { site: DeployedSite }) {
  const className =
    'inline-flex items-center gap-0.5 rounded-chip text-accent-ink underline-offset-4 opacity-0 transition-opacity duration-base hover:underline focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-accent-ink group-hover:opacity-100 group-focus-within:opacity-100 touch:opacity-100';
  if (previewOnly(site))
    return (
      <button className={className} onClick={() => void openPreview(site)} type="button">
        用预览链接打开
        <ArrowUpRightIcon className="size-3" />
      </button>
    );
  return (
    <a className={className} href={siteAddress(site)} rel="noreferrer" target="_blank">
      在浏览器中打开
      <ArrowUpRightIcon className="size-3" />
    </a>
  );
}

function SiteRow({
  site,
  now,
  editing,
  onEdit,
  onAnalytics,
  onUpdate,
  onSettings,
}: {
  site: DeployedSite;
  now: number;
  editing: boolean;
  onEdit?: () => void;
  onAnalytics?: () => void;
  onUpdate: () => void;
  onSettings: () => void;
}) {
  const access = shownAccess(site);
  const offline = Boolean(site.unpublishedAt);
  const waiting = site.pendingDomains.filter((entry) => entry.domain !== site.customDomain);
  const deployed = site.lastState.deployedAt;
  return (
    <li className="group grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-4 px-4 py-3 transition-colors duration-base hover:bg-hover @md:grid-cols-[minmax(0,1fr)_6rem_9rem]">
      <div className="flex min-w-0 items-center gap-3">
        <SiteThumbnail className="w-24" site={site} />
        <div className="grid min-w-0 gap-0.5">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <h3 className="min-w-0 truncate text-ui-headline text-ink">{siteTitle(site)}</h3>
            <StatusPill dot={false} size="sm" tone="neutral">
              {providerNames[site.provider]}
            </StatusPill>
            {offline ? (
              <StatusPill size="sm" tone="orange">
                已撤销发布
              </StatusPill>
            ) : (
              access && (
                <StatusPill size="sm" tone={access.pill.tone}>
                  {access.pill.label}
                </StatusPill>
              )
            )}
            {site.lastState.findings.length > 0 && (
              <StatusPill size="sm" tone="orange">
                发布时含疑似敏感内容
              </StatusPill>
            )}
          </div>
          <p className="min-w-0 truncate text-ui-callout text-ink-2" title={siteAddress(site)}>
            {hostOf(siteAddress(site))}
          </p>
          <p className="flex min-w-0 flex-wrap items-center gap-x-3 text-ui-subhead text-ink-3">
            <time dateTime={deployed} title={`最近部署：${dateFormat.format(new Date(deployed))}`}>
              {updatedLabel(deployed, now)}
            </time>
            {!offline && <OpenInBrowser site={site} />}
          </p>
          {waiting.length > 0 && (
            <p className="min-w-0 truncate text-ui-subhead text-ink-2">
              {waiting
                .map((entry) => `${entry.domain} · ${domainStateLabels[entry.state]}`)
                .join('，')}
            </p>
          )}
          <p
            className="text-ui-subhead text-ink-3 @md:hidden"
            title={visitorDataNote(site.provider)}
          >
            7日访客：没有数据
          </p>
        </div>
      </div>
      <p
        className="hidden text-ui-callout text-ink-3 @md:block"
        title={visitorDataNote(site.provider)}
      >
        没有数据
      </p>
      <div className="flex items-center justify-end gap-2">
        <Button
          disabled={offline}
          onClick={() => void copyLink(site)}
          size="sm"
          title={
            offline
              ? '网站已撤销发布，恢复上线后才能分享。'
              : previewOnly(site)
                ? '复制预览链接，约 3 小时内有效'
                : '复制网址'
          }
          variant="secondary"
        >
          分享
        </Button>
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button aria-label={`管理 ${siteTitle(site)}`} size="sm" variant="secondary">
              管理
              <ChevronDownIcon className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-36">
            {onEdit && (
              <DropdownMenuItem disabled={editing} onSelect={onEdit}>
                <PencilSquareIcon />
                编辑
              </DropdownMenuItem>
            )}
            {onAnalytics && (
              <DropdownMenuItem onSelect={onAnalytics}>
                <ChartBarIcon />
                分析
              </DropdownMenuItem>
            )}
            <DropdownMenuItem disabled={offline} onSelect={onUpdate}>
              <ArrowPathIcon />
              更新
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onSettings}>
              <Cog6ToothIcon />
              设置
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </li>
  );
}

function RedeployDialog({
  site,
  onClose,
  onOpenSettings,
}: {
  site: DeployedSite;
  onClose: () => void;
  onOpenSettings?: () => void;
}) {
  const cache = useQueryClient();
  const status = useCredentialStatus();
  const missing = status.data ? !status.data.configured[site.provider] : false;
  const preview = useQuery({
    queryKey: ['deploy', 'preview', site.id],
    queryFn: () => deployClient.preview(site.id),
    enabled: status.isSuccess && !missing,
    gcTime: 0,
    retry: false,
  });
  const redeploy = useMutation({
    mutationFn: () => deployClient.redeploy(site.id),
    onSuccess: async (next) => {
      await cache.invalidateQueries({ queryKey: sitesKey });
      showToast({ variant: 'success', title: `已更新 ${next.name}` });
      onClose();
    },
  });
  const plan = preview.data;
  const size = plan ? formatBytes(plan.totalBytes) : null;
  return (
    <Dialog onOpenChange={(open) => !open && !redeploy.isPending && onClose()} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>更新网站 {siteTitle(site)}</DialogTitle>
          <DialogClose aria-label="关闭" disabled={redeploy.isPending} />
        </DialogHeader>
        <DialogDescription>
          用目录当前的内容覆盖 {providerNames[site.provider]} 上的这个网站。
        </DialogDescription>
        {missing && (
          <ErrorText className="mt-3">
            这台电脑上还没有 {providerNames[site.provider]} 的凭据。请先在「设置 ›
            网站发布」添加，再回来更新。
          </ErrorText>
        )}
        {preview.error && <ErrorText className="mt-3">{errorMessage(preview.error)}</ErrorText>}
        {!plan && !preview.error && !missing && (
          <p className="mt-3 text-ui-callout text-ink-2">正在检查目录…</p>
        )}
        {plan && (
          <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-ui-callout">
            <dt className="text-ink-2">平台</dt>
            <dd>{providerNames[plan.provider]}</dd>
            <dt className="text-ink-2">操作</dt>
            <dd>覆盖已登记的站点 {plan.name}</dd>
            <dt className="text-ink-2">文件数</dt>
            <dd>{plan.fileCount}</dd>
            <dt className="text-ink-2">总大小</dt>
            <dd>{size ?? '0 B'}</dd>
            {plan.ignored.length > 0 && (
              <>
                <dt className="text-ink-2">已忽略</dt>
                <dd className="truncate">{plan.ignored.join('、')}</dd>
              </>
            )}
            {plan.findings.length > 0 && (
              <>
                <dt className="text-warning">疑似敏感内容</dt>
                <dd className="grid gap-0.5 text-warning">
                  {plan.findings.slice(0, 20).map((item) => (
                    <span className="truncate" key={`${item.path}:${item.rule}`}>
                      {item.path}（{item.rule}）
                    </span>
                  ))}
                  {plan.findings.length > 20 && <span>另有 {plan.findings.length - 20} 处</span>}
                </dd>
              </>
            )}
            <dt className="text-ink-2">公开范围</dt>
            <dd>{plan.access}</dd>
          </dl>
        )}
        {plan && plan.notices.length > 0 && (
          <ul className="mt-3 grid gap-1 text-ui-subhead text-ink-2">
            {plan.notices.map((notice) => (
              <li key={notice}>{notice}</li>
            ))}
          </ul>
        )}
        {redeploy.error && <ErrorText className="mt-3">{errorMessage(redeploy.error)}</ErrorText>}
        <DialogFooter>
          <Button disabled={redeploy.isPending} onClick={onClose} variant="secondary">
            取消
          </Button>
          {missing && onOpenSettings ? (
            <Button onClick={onOpenSettings} variant="accent">
              打开网站发布设置
            </Button>
          ) : (
            <Button
              disabled={!plan || redeploy.isPending}
              onClick={() => redeploy.mutate()}
              variant="accent"
            >
              {redeploy.isPending ? '正在发布…' : '确认发布'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RemoveDialog({
  site,
  onClose,
  onRemoved,
}: {
  site: DeployedSite;
  onClose: () => void;
  onRemoved: () => void;
}) {
  const cache = useQueryClient();
  const remove = useMutation({
    mutationFn: (localOnly: boolean) => deployClient.remove({ id: site.id, localOnly }),
    onSuccess: async (result) => {
      onRemoved();
      await cache.invalidateQueries({ queryKey: sitesKey });
      showToast({ variant: 'success', title: result.message });
      onClose();
    },
  });
  const status = useCredentialStatus();
  const missing = status.data ? !status.data.configured[site.provider] : false;
  const failed = remove.isError && remove.variables === false;
  const localOnly = failed || missing;
  const platform = providerNames[site.provider];
  return (
    <ConfirmDialog
      busy={remove.isPending}
      confirmLabel={localOnly ? '仅从列表移除' : `在 ${platform} 上删除`}
      description={
        missing && !failed
          ? `这台电脑上还没有 ${platform} 的凭据，无法从 ${platform} 删除「${siteTitle(site)}」。可以先在「设置 › 网站发布」添加凭据再来删除，或只把它从这里的列表移除，平台上的网站会继续在线。`
          : failed
            ? `${platform} 上的删除没有成功。可以稍后重试，或只把它从这里的列表移除，平台上的网站会继续在线，需要你到 ${platform} 控制台自己删除。`
            : `「${siteTitle(site)}」会从 ${platform} 上删除并立即下线，链接随之失效。无法撤销，你本地的文件不受影响。`
      }
      destructive
      error={remove.error ? errorMessage(remove.error) : null}
      onConfirm={() => remove.mutate(localOnly)}
      onOpenChange={(open) => !open && !remove.isPending && onClose()}
      open
      title={failed ? '删除没有完成' : '删除这个网站？'}
    />
  );
}
