import { t as i18nT } from '../../../core/protocol/i18n';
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
  .regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/, 'deploy.projectname_can_only_use');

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
    throw localFailure(
      'validate',
      parsed.error.issues.map((issue) => i18nT(issue.message)).join('；'),
    );
  const existing = parsed.data.siteId ? getSite(parsed.data.siteId) : null;
  if (existing && parsed.data.provider && parsed.data.provider !== existing.provider)
    throw localFailure(
      'validate',
      i18nT('deploy.site_is_registered_in', {
        value0: existing.name,
        value1: i18nT(providerNames[existing.provider]),
      }),
    );
  if (existing?.unpublishedAt)
    throw localFailure(
      'validate',
      i18nT('deploy.the_website_has_been_2', { value0: existing.name }),
      existing.provider,
    );
  const provider = existing?.provider ?? resolveProvider(parsed.data.provider);
  const credential = credentialFor(provider);
  const name = existing?.name ?? parsed.data.projectName;
  progress(i18nT('deploy.check_directory'));
  const bundle = await collectSite(parsed.data.path, roots);
  const spa = parsed.data.spa ?? false;
  const files = spaFiles(provider, bundle.files, spa);
  const notices = preflight(provider, { files, totalBytes: bundle.totalBytes });
  if (provider === 'vercel') notices.push(i18nT('deploy.hobby_is_for_personal'));
  if (
    provider !== 'edgeone' &&
    provider !== 'edgeone-china' &&
    !existing?.customDomain &&
    !existing?.pendingDomains.length
  )
    notices.push(i18nT('deploy.the_default_domain_name_2'));
  progress(i18nT('deploy.scan_for_sensitive_content'));
  const findings = await scanFiles(bundle.files);
  if (!existing) {
    const registered = sitesByName(provider, name)[0];
    if (registered)
      throw localFailure(
        'validate',
        i18nT('deploy.this_machine_has_registered', {
          value0: i18nT(providerNames[provider]),
          value1: name,
          value2: registered.url,
          value3: registered.id,
        }),
        provider,
      );
    if (await adapterFor(provider).exists(credential as never, name, signal))
      throw localFailure(
        'validate',
        i18nT('deploy.there_is_already_a', {
          value0: i18nT(providerNames[provider]),
          value1: name,
        }),
        provider,
      );
  }
  return { provider, name, existing, bundle, files, findings, notices, spa, credential };
}

const previewAccess = 'deploy.preview_link_only_valid';

export function expectedAccess({ provider, existing, credential }: PreparedDeploy) {
  const last = existing?.lastState.access;
  if (last) {
    if (last.kind === 'preview' && existing.customDomain)
      return i18nT('deploy.custom_domain_names_are');
    const access = {
      public: last.checked ? i18nT('deploy.public') : i18nT('deploy.the_platform_is_set'),
      restricted: i18nT('deploy.restricted_access'),
      preview: i18nT(previewAccess),
      regional: i18nT('deploy.only_accessible_outside_mainland'),
      unchecked: i18nT('deploy.not_confirmed_for_public'),
    };
    return i18nT('deploy.last_published', { value0: access[last.kind] });
  }
  const area = (credential as { area?: string }).area;
  switch (provider) {
    case 'cloudflare':
      return i18nT('deploy.public');
    case 'netlify':
      return i18nT('deploy.may_only_be_accessible');
    case 'vercel':
      return i18nT('deploy.official_url_is_public');
    case 'edgeone-china':
    case 'edgeone':
      if (existing?.customDomain) return i18nT('deploy.custom_domain_names_are');
      return area === 'overseas'
        ? i18nT('deploy.only_accessible_outside_mainland')
        : i18nT(previewAccess);
  }
}

function confirmationFields(prepared: PreparedDeploy) {
  const { provider, name, existing, bundle, files, findings, notices } = prepared;
  return [
    {
      label: i18nT('deploy.operation'),
      value: existing
        ? i18nT('deploy.coverage_site', {
            value0: name,
            value1: existing.customDomain ? `https://${existing.customDomain}` : existing.url,
          })
        : i18nT('deploy.create_a_new_site', { value0: name }),
    },
    { label: i18nT('deploy.platform'), value: i18nT(providerNames[provider]) },
    {
      label: i18nT('deploy.post_content'),
      value: i18nT('deploy.files', {
        value0: files.length,
        value1: formatBytes(files.reduce((sum, file) => sum + file.size, 0)),
      }),
    },
    { label: i18nT('deploy.access_scope'), value: expectedAccess(prepared) },
    ...(findings.length
      ? [
          {
            label: i18nT('deploy.suspected_sensitive_content'),
            value: findings
              .slice(0, 20)
              .map((finding) => `${finding.path}（${finding.rule}）`)
              .join('、'),
          },
        ]
      : []),
    { label: i18nT('deploy.directory'), value: bundle.root },
    ...(prepared.spa
      ? [
          {
            label: i18nT('deploy.single_page_application'),
            value: i18nT('deploy.unknown_path_returns_index'),
          },
        ]
      : []),
    ...(bundle.ignored.length
      ? [{ label: i18nT('deploy.ignored'), value: bundle.ignored.slice(0, 20).join('、') }]
      : []),
    ...(bundle.skippedLinks.length
      ? [
          {
            label: i18nT('deploy.symbolic_links_skipped'),
            value: bundle.skippedLinks.slice(0, 20).join('、'),
          },
        ]
      : []),
    ...notices.map((notice) => ({ label: i18nT('deploy.tips'), value: notice })),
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
  context.progress(i18nT('deploy.post_to', { value0: i18nT(providerNames[provider]) }));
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
  context.progress(i18nT('deploy.check_if_visitors_can'));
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
  context.progress(i18nT('deploy.published'));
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
