import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowPathIcon,
  ArrowUpRightIcon,
  ChartBarIcon,
  Cog6ToothIcon,
  LinkIcon,
  PaperAirplaneIcon,
  PencilIcon,
  TrashIcon,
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
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../../../ui/DropdownMenu';
import { EmptyState } from '../../../ui/EmptyState';
import { formatBytes } from '../../../ui/format-bytes';
import { StatusPill } from '../../../ui/StatusPill';
import { showToast } from '../../../ui/Toast';
import { useNow } from '../../../ui/use-now';
import { domainStateLabels, providerNames, siteTitle, type DeployedSite } from '../contract';
import { deployClient, sitesKey, useCredentialStatus, useDomainStatus, useSites } from './client';
import { DomainDialog } from './DomainDialog';
import type { SiteLayout } from './preferences';
import { editSite } from './site-chat';
import {
  copyLink,
  dateFormat,
  openPreview,
  previewOnly,
  siteAddress,
  updatedLabel,
} from './site-links';
import { PublicationDialog, SiteAnalysisDialog, SiteSettingsDialog } from './SiteSettingsDialog';
import { SiteThumbnail } from './SiteThumbnail';

export function SiteList({
  filter,
  layout,
  empty,
  activeSiteId,
  onOpenSettings,
  navigate,
}: {
  filter: 'all' | 'published' | 'unpublished';
  layout: SiteLayout;
  empty: ReactNode;
  activeSiteId?: string;
  onOpenSettings?: () => void;
  navigate: Navigate;
}) {
  const sites = useSites();
  const now = useNow(60_000);
  const [analysis, setAnalysis] = useState<DeployedSite | null>(null);
  const [publishing, setPublishing] = useState<DeployedSite | null>(null);
  const [removing, setRemoving] = useState<DeployedSite | null>(null);
  const [domains, setDomains] = useState<DeployedSite | null>(null);
  const [settingsId, setSettingsId] = useState<string | null>(null);
  const edit = useMutation({
    mutationFn: (site: DeployedSite) => editSite(navigate, site),
    onError: (error) =>
      showToast({ variant: 'error', title: '没能打开对话', description: errorMessage(error) }),
  });
  if (sites.error) return <ErrorText>{errorMessage(sites.error)}</ErrorText>;
  if (!sites.data) return null;
  if (!sites.data.length) return empty;
  const grid = layout === 'grid';
  const shown = sites.data
    .filter(
      (site) => filter === 'all' || Boolean(site.unpublishedAt) === (filter === 'unpublished'),
    )
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const settings = settingsId ? sites.data.find((site) => site.id === settingsId) : undefined;
  return (
    <>
      {shown.length ? (
        <ul
          aria-label="网站列表"
          className={
            grid
              ? 'grid min-w-0 gap-app-gap @md:grid-cols-2 @3xl:grid-cols-3'
              : 'min-w-0 overflow-hidden rounded-card bg-surface shadow-card in-data-wallpaper:wallpaper-panel'
          }
        >
          {shown.map((site) => (
            <SiteRow
              active={site.id === activeSiteId}
              grid={grid}
              editing={edit.isPending}
              key={site.id}
              now={now}
              onAnalyze={() => setAnalysis(site)}
              onEdit={() => edit.mutate(site)}
              onSettings={() => setSettingsId(site.id)}
              onPublish={() => setPublishing(site)}
              onRemove={() => setRemoving(site)}
              site={site}
            />
          ))}
        </ul>
      ) : (
        <EmptyState title={filter === 'published' ? '没有已发布的网站' : '没有未发布的网站'} />
      )}
      {analysis && <SiteAnalysisDialog onClose={() => setAnalysis(null)} site={analysis} />}
      {settings && (
        <SiteSettingsDialog
          onClose={() => setSettingsId(null)}
          onDomains={() => setDomains(settings)}
          onRemove={() => setRemoving(settings)}
          site={settings}
        />
      )}
      {publishing &&
        (publishing.unpublishedAt ? (
          <PublicationDialog onClose={() => setPublishing(null)} site={publishing} />
        ) : (
          <RedeployDialog
            onClose={() => setPublishing(null)}
            onOpenSettings={onOpenSettings}
            site={publishing}
          />
        ))}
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

const hoverAction =
  'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-chip text-ink-2 opacity-0 transition-opacity duration-base hover:text-ink focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-accent-ink group-hover:opacity-100 group-focus-within:opacity-100 touch:opacity-100';

function HoverOpen({ site }: { site: DeployedSite }) {
  const preview = previewOnly(site);
  const content = (
    <>
      <span className="sr-only @3xl:not-sr-only">
        {preview ? '用预览链接打开' : '在浏览器中打开'}
      </span>
      <ArrowUpRightIcon className="size-3.5" />
    </>
  );
  return preview ? (
    <button className={hoverAction} onClick={() => void openPreview(site)} type="button">
      {content}
    </button>
  ) : (
    <a className={hoverAction} href={siteAddress(site)} rel="noreferrer" target="_blank">
      {content}
    </a>
  );
}

function focusSite(node: HTMLLIElement | null) {
  node?.focus();
}

function SiteRow({
  active,
  grid,
  site,
  now,
  editing,
  onAnalyze,
  onEdit,
  onPublish,
  onRemove,
  onSettings,
}: {
  site: DeployedSite;
  now: number;
  active: boolean;
  grid: boolean;
  editing: boolean;
  onAnalyze: () => void;
  onEdit: () => void;
  onPublish: () => void;
  onRemove: () => void;
  onSettings: () => void;
}) {
  useDomainStatus(site);
  const offline = Boolean(site.unpublishedAt);
  const deployed = site.lastState.deployedAt;
  const address = offline ? '已撤销发布' : siteAddress(site);
  const open = !offline && <HoverOpen site={site} />;
  const actionClass = grid
    ? 'gap-1 px-1 text-ui-body hover:bg-transparent aria-expanded:bg-transparent'
    : 'rounded-control text-ink';
  const waiting = offline
    ? ''
    : site.pendingDomains
        .filter((entry) => entry.domain !== site.customDomain)
        .map((entry) => `${entry.domain} · ${domainStateLabels[entry.state]}`)
        .join('、');
  return (
    <li
      ref={active ? focusSite : undefined}
      tabIndex={active ? -1 : undefined}
      className={
        grid
          ? 'group grid min-w-0 content-start gap-1'
          : 'group grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-4 border-b border-line px-3 py-3 transition-colors duration-base last:border-0 hover:bg-hover has-aria-expanded:bg-hover'
      }
    >
      <div
        className={
          grid ? '@container relative grid min-w-0 gap-2' : 'flex min-w-0 items-stretch gap-4'
        }
      >
        <SiteThumbnail
          className={
            grid
              ? 'w-full rounded-card transition-opacity duration-base group-hover:opacity-90 in-data-wallpaper:wallpaper-panel'
              : 'w-32 self-center'
          }
          site={site}
        />
        {grid && site.lastState.findings.length > 0 && (
          <span className="absolute top-2 left-2 flex rounded-full bg-surface shadow-hairline">
            <StatusPill className="text-ui-callout" size="sm" tone="orange">
              含疑似敏感内容
            </StatusPill>
          </span>
        )}
        <div className={grid ? 'grid min-w-0 gap-1 px-1' : 'flex min-w-0 flex-col justify-between'}>
          <h3 className="min-w-0 truncate text-ui-body text-ink" title={siteTitle(site)}>
            {siteTitle(site)}
          </h3>
          <p className="flex min-w-0 items-center gap-2 text-ui-callout text-ink-2">
            <span className="truncate" title={offline ? undefined : address}>
              {address}
            </span>
            {waiting && (
              <span className="max-w-1/2 shrink-0 truncate text-warning" title={waiting}>
                {waiting}
              </span>
            )}
            {grid && open}
          </p>
          {!grid && (
            <p className="flex min-w-0 items-center gap-x-3 text-ui-callout text-ink-2">
              <span className="truncate">
                {providerNames[site.provider]} ·{' '}
                <time
                  dateTime={deployed}
                  title={`最近部署：${dateFormat.format(new Date(deployed))}`}
                >
                  {updatedLabel(deployed, now)}
                </time>
              </span>
              {open}
            </p>
          )}
        </div>
      </div>
      <div
        className={
          grid ? 'flex items-center justify-between' : 'flex items-center justify-end gap-1'
        }
      >
        <Button
          className={`${actionClass} disabled:text-ink-3`}
          disabled={offline}
          onClick={() => void copyLink(site)}
          size={grid ? null : undefined}
          title={
            offline ? undefined : previewOnly(site) ? '复制预览链接，约 3 小时内有效' : '复制网址'
          }
          variant="ghost"
        >
          <LinkIcon />
          分享
        </Button>
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button
              aria-label={`管理 ${siteTitle(site)}`}
              className={actionClass}
              size={grid ? null : undefined}
              variant="ghost"
            >
              {grid && <Cog6ToothIcon />}
              管理
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-40">
            <DropdownMenuItem disabled={editing} onSelect={onEdit}>
              <PencilIcon />
              编辑
            </DropdownMenuItem>
            {offline ? (
              <>
                <DropdownMenuItem onSelect={onAnalyze}>
                  <ChartBarIcon />
                  分析
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={onPublish}>
                  <PaperAirplaneIcon />
                  发布
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={onRemove} variant="destructive">
                  <TrashIcon />
                  删除
                </DropdownMenuItem>
              </>
            ) : (
              <>
                <DropdownMenuItem onSelect={onPublish}>
                  <ArrowPathIcon />
                  更新
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={onSettings}>
                  <Cog6ToothIcon />
                  设置
                </DropdownMenuItem>
              </>
            )}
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
      <DialogContent className="flex flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle>更新网站</DialogTitle>
          <DialogClose aria-label="关闭" disabled={redeploy.isPending} />
        </DialogHeader>
        <div className="-mx-6 min-h-0 overflow-y-auto px-6">
          <DialogDescription className="wrap-anywhere">
            将覆盖 {providerNames[site.provider]} 上的「{siteTitle(site)}」（{siteAddress(site)}）
          </DialogDescription>
          {missing && (
            <ErrorText className="mt-3">请先添加 {providerNames[site.provider]} 凭据。</ErrorText>
          )}
          {preview.error && <ErrorText className="mt-3">{errorMessage(preview.error)}</ErrorText>}
          {!plan && !preview.error && !missing && (
            <p className="mt-3 text-ui-callout text-ink-2">正在检查目录…</p>
          )}
          {plan && (
            <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-ui-callout">
              <dt className="text-ink-2">发布内容</dt>
              <dd>
                {plan.fileCount} 个文件 · {size ?? '0 B'}
              </dd>
              <dt className="text-ink-2">访问范围</dt>
              <dd>{plan.access}</dd>
              {plan.findings.length > 0 && (
                <>
                  <dt className="text-warning">疑似敏感内容</dt>
                  <dd className="grid gap-0.5 text-warning">
                    {plan.findings.slice(0, 20).map((item) => (
                      <span className="wrap-anywhere" key={`${item.path}:${item.rule}`}>
                        {item.path}（{item.rule}）
                      </span>
                    ))}
                    {plan.findings.length > 20 && <span>另有 {plan.findings.length - 20} 处</span>}
                  </dd>
                </>
              )}
              <dt className="text-ink-2">目录</dt>
              <dd className="truncate" title={site.workspaceDir}>
                {site.workspaceDir}
              </dd>
              {plan.ignored.length > 0 && (
                <>
                  <dt className="text-ink-2">已忽略</dt>
                  <dd className="truncate" title={plan.ignored.join('、')}>
                    {plan.ignored.join('、')}
                  </dd>
                </>
              )}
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
        </div>
        <DialogFooter className="shrink-0">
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
              {redeploy.isPending ? '正在更新…' : '覆盖更新'}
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
        <span className="wrap-anywhere">
          {missing && !failed && `缺少 ${platform} 凭据。`}
          {localOnly
            ? `仅从列表移除「${siteTitle(site)}」会保留 ${platform} 上的网站。`
            : `「${siteTitle(site)}」${site.unpublishedAt ? '' : '将立即下线，'}删除后无法恢复。本地文件会保留。`}
        </span>
      }
      destructive
      error={remove.error ? errorMessage(remove.error) : null}
      onConfirm={() => remove.mutate(localOnly)}
      onOpenChange={(open) => !open && !remove.isPending && onClose()}
      open
      title={failed ? '删除失败' : localOnly ? '从列表移除网站？' : '删除网站？'}
    />
  );
}
