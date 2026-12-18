import { join } from 'node:path';
import { z } from 'zod';
import type {
  SiteDeployContext,
  SiteDeployer,
  SiteDeployInput,
  SiteDeployOutcome,
  SiteDeployPlan,
} from '../../../core/capabilities/site-deploy';
import { ToolError } from '../../../core/capabilities/domain-tools';
import {
  providerNames,
  type DeployedSite,
  type SensitiveFinding,
  type SiteProvider,
} from '../contract';
import { siteAccessAfterDeploy } from './access';
import { adapterFor } from './adapters';
import { vercelSpaConfig } from './adapters/vercel';
import { credentialFor, resolveProvider, type Credential } from './credentials';
import { DeployError, failureOutcome, localFailure } from './errors';
import { getSite, recordDeployment, sitesByName } from './registry';
import { scanFiles } from './sensitive-scan';
import {
  collectSite,
  MiB,
  preflight,
  withGenerated,
  type SiteBundle,
  type SiteFile,
} from './site-files';

export const siteName = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/,
    'projectName 只能用小写字母、数字和连字符，长度 1 到 63，首尾不能是连字符。',
  );

const inputSchema = z.object({
  path: z.string().trim().min(1),
  projectName: siteName,
  provider: z.string().optional(),
  siteId: z.uuid().optional(),
  spa: z.boolean().optional(),
});

const RUN_TIMEOUT_MS = 15 * 60_000;

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < MiB) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / MiB).toFixed(1)} MiB`;
}

export interface PreparedDeploy {
  provider: SiteProvider;
  name: string;
  existing: DeployedSite | null;
  bundle: SiteBundle;
  files: SiteFile[];
  findings: SensitiveFinding[];
  notices: string[];
  spa: boolean;
  credential: Credential;
}

function spaFiles(provider: SiteProvider, files: SiteFile[], spa: boolean) {
  if (!spa) return files;
  if (provider === 'netlify') return withGenerated(files, '_redirects', '/* /index.html 200\n');
  if (provider === 'vercel') return withGenerated(files, 'vercel.json', vercelSpaConfig);
  return files;
}

function toolFailure(error: unknown) {
  return error instanceof ToolError
    ? new DeployError({
        provider: null,
        stage: 'prepare',
        status: null,
        code: error.code,
        message: error.message,
        retryable: false,
      })
    : error;
}

export async function prepareDeploy(
  input: { path: string; projectName: string; provider?: string; siteId?: string; spa?: boolean },
  roots: string[],
  signal: AbortSignal,
  progress: (stage: string) => void,
): Promise<PreparedDeploy> {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success)
    throw localFailure('validate', parsed.error.issues.map((issue) => issue.message).join('；'));
  const existing = parsed.data.siteId ? getSite(parsed.data.siteId) : null;
  if (existing && parsed.data.provider && parsed.data.provider !== existing.provider)
    throw localFailure(
      'validate',
      `站点 ${existing.name} 登记在 ${providerNames[existing.provider]}，更新时不能换平台。要发布到其他平台请新建站点。`,
    );
  if (existing?.unpublishedAt)
    throw localFailure(
      'validate',
      `网站 ${existing.name} 已撤销发布，请先在「网站 › 管理 › 发布」恢复上线。`,
      existing.provider,
    );
  const provider = existing?.provider ?? resolveProvider(parsed.data.provider);
  const credential = credentialFor(provider);
  const name = existing?.name ?? parsed.data.projectName;
  progress('校验目录');
  const bundle = await collectSite(parsed.data.path, roots);
  const spa = parsed.data.spa ?? false;
  const files = spaFiles(provider, bundle.files, spa);
  const notices = preflight(provider, { files, totalBytes: bundle.totalBytes });
  if (provider === 'vercel') notices.push('Hobby 仅限个人或非商业用途。');
  if (
    provider !== 'edgeone' &&
    provider !== 'edgeone-china' &&
    !existing?.customDomain &&
    !existing?.pendingDomains.length
  )
    notices.push('默认域名在中国大陆可能无法访问。');
  progress('扫描敏感内容');
  const findings = await scanFiles(bundle.files);
  if (!existing) {
    const registered = sitesByName(provider, name)[0];
    if (registered)
      throw localFailure(
        'validate',
        `本机已登记过 ${providerNames[provider]} 上的网站 ${name}（${registered.url}，siteId ${registered.id}）。要更新它，请传这个 siteId；要另建网站，请换一个 projectName。`,
        provider,
      );
    if (await adapterFor(provider).exists(credential as never, name, signal))
      throw localFailure(
        'validate',
        `${providerNames[provider]} 账号里已有名为 ${name} 的项目，但本机没有它的发布记录（可能是在平台上或别的电脑上建的）。为避免覆盖，请换一个 projectName。`,
        provider,
      );
  }
  return { provider, name, existing, bundle, files, findings, notices, spa, credential };
}

const previewAccess = '仅限预览链接，约 3 小时有效';

export function expectedAccess({ provider, existing, credential }: PreparedDeploy) {
  const last = existing?.lastState.access;
  if (last) {
    if (last.kind === 'preview' && existing.customDomain) return '自定义域名可访问';
    const access = {
      public: last.checked ? '公开' : '平台设为公开，访问未验证',
      restricted: '访问受限',
      preview: previewAccess,
      regional: '仅限中国大陆以外访问',
      unchecked: '未确认能否公开访问',
    };
    return `上次发布：${access[last.kind]}`;
  }
  const area = (credential as { area?: string }).area;
  switch (provider) {
    case 'cloudflare':
      return '公开';
    case 'netlify':
      return '可能仅团队成员可访问';
    case 'vercel':
      return '正式网址默认公开';
    case 'edgeone-china':
    case 'edgeone':
      if (existing?.customDomain) return '自定义域名可访问';
      return area === 'overseas' ? '仅限中国大陆以外访问' : previewAccess;
  }
}

function confirmationFields(prepared: PreparedDeploy) {
  const { provider, name, existing, bundle, files, findings, notices } = prepared;
  return [
    {
      label: '操作',
      value: existing
        ? `覆盖站点 ${name}（${existing.customDomain ? `https://${existing.customDomain}` : existing.url}）`
        : `新建站点 ${name}`,
    },
    { label: '平台', value: providerNames[provider] },
    {
      label: '发布内容',
      value: `${files.length} 个文件 · ${formatBytes(files.reduce((sum, file) => sum + file.size, 0))}`,
    },
    { label: '访问范围', value: expectedAccess(prepared) },
    ...(findings.length
      ? [
          {
            label: '疑似敏感内容',
            value: findings
              .slice(0, 20)
              .map((finding) => `${finding.path}（${finding.rule}）`)
              .join('、'),
          },
        ]
      : []),
    { label: '目录', value: bundle.root },
    ...(prepared.spa ? [{ label: '单页应用', value: '未知路径返回 index.html' }] : []),
    ...(bundle.ignored.length
      ? [{ label: '已忽略', value: bundle.ignored.slice(0, 20).join('、') }]
      : []),
    ...(bundle.skippedLinks.length
      ? [{ label: '跳过的符号链接', value: bundle.skippedLinks.slice(0, 20).join('、') }]
      : []),
    ...notices.map((notice) => ({ label: '提示', value: notice })),
  ];
}

export async function runDeploy(
  prepared: PreparedDeploy,
  context: {
    sessionId: string | null;
    projectId: string | null;
    signal: AbortSignal;
    progress(stage: string): void;
    pollMs?: number;
  },
) {
  const signal = AbortSignal.any([context.signal, AbortSignal.timeout(RUN_TIMEOUT_MS)]);
  const { provider, existing } = prepared;
  context.progress(`发布到 ${providerNames[provider]}`);
  const result = await adapterFor(provider).deploy(
    prepared.credential as never,
    {
      name: prepared.name,
      files: prepared.files,
      spa: prepared.spa,
      projectRef: existing?.projectRef ?? null,
      domainOrder: existing?.lastState.customDomains,
    },
    { signal, progress: context.progress, pollMs: context.pollMs },
  );
  context.progress('检查访客能否打开');
  const access = await siteAccessAfterDeploy(
    provider,
    result.url,
    result.access,
    signal,
    context.pollMs,
  );
  const site = recordDeployment({
    ...(existing && { siteId: existing.id }),
    provider,
    name: result.name,
    projectRef: result.projectRef,
    url: result.url,
    customDomain: result.customDomain,
    workspaceDir: prepared.bundle.root,
    projectId: existing && !context.sessionId ? existing.projectId : context.projectId,
    sessionId: existing && !context.sessionId ? existing.sessionId : context.sessionId,
    state: {
      status: 'ready',
      deployId: result.deployId,
      fileCount: prepared.files.length,
      totalBytes: prepared.files.reduce((sum, file) => sum + file.size, 0),
      ignored: prepared.bundle.ignored,
      findings: prepared.findings,
      spa: prepared.spa,
      deployedAt: new Date().toISOString(),
      access,
      ...(result.deploymentUrl && { deploymentUrl: result.deploymentUrl }),
      ...(result.aliases && { aliases: result.aliases }),
      ...(result.customDomains && { customDomains: result.customDomains }),
    },
  });
  context.progress('已发布');
  const needsPreview = access.kind === 'preview' && !site.customDomain;
  return {
    site,
    previewUrl: needsPreview ? result.previewUrl : undefined,
    previewExpiresAt: needsPreview ? result.previewExpiresAt : undefined,
  };
}

export const siteDeployer: SiteDeployer = {
  async prepare(
    input: SiteDeployInput,
    context: SiteDeployContext,
  ): Promise<{ plan: SiteDeployPlan } | { outcome: SiteDeployOutcome }> {
    let prepared: PreparedDeploy;
    try {
      prepared = await prepareDeploy(input, context.roots, context.signal, context.progress);
    } catch (error) {
      return { outcome: failureOutcome(toolFailure(error), null, 'prepare') };
    }
    const plan: SiteDeployPlan = {
      entry: join(prepared.bundle.root, 'index.html'),
      fields: confirmationFields(prepared),
      findings: prepared.findings,
      async run(runContext) {
        try {
          const { site, previewUrl, previewExpiresAt } = await runDeploy(prepared, runContext);
          const { access, deploymentUrl } = site.lastState;
          return {
            ok: true,
            siteId: site.id,
            provider: site.provider,
            name: site.name,
            url: site.url,
            customDomain: site.customDomain ? `https://${site.customDomain}` : null,
            ...(access && { access: { kind: access.kind, note: access.note } }),
            ...(previewUrl && { previewUrl, previewExpiresAt }),
            ...(deploymentUrl && { deploymentUrl }),
            mode: prepared.existing ? 'updated' : 'created',
            fileCount: site.lastState.fileCount,
            totalBytes: site.lastState.totalBytes,
            ignored: prepared.bundle.ignored,
            skippedSymlinks: prepared.bundle.skippedLinks,
            sensitiveFindings: prepared.findings,
          };
        } catch (error) {
          runContext.signal.throwIfAborted();
          return failureOutcome(
            error instanceof DeployError ? error : toolFailure(error),
            prepared.provider,
            'deploy',
          );
        }
      },
    };
    return { plan };
  },
};
