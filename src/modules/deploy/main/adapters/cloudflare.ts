import { t as i18nT } from '../../../../core/protocol/i18n';
import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import type { Credential } from '../credentials';
import { DeployError, localFailure } from '../errors';
import { json, send, type Endpoint, type ErrorReader } from '../http';
import { fileContent, mimeType, type SiteFile } from '../site-files';
import { inBindingOrder } from '../domains/order';
import type { Adapter } from './types';

type Cloudflare = Credential<'cloudflare'>;

const base = 'https://api.cloudflare.com/client/v4';
const compatibilityDate = '2025-09-01';

interface Envelope<T> {
  success: boolean;
  result: T;
  errors?: { code: number; message: string }[];
}

export const readCloudflareError: ErrorReader = (body) => {
  const errors = (body as Envelope<unknown> | null)?.errors ?? [];
  return {
    code: errors.length ? errors.map((error) => error.code).join(',') : null,
    message: errors.map((error) => error.message).join('; '),
  };
};

const endpoint = (stage: string, signal?: AbortSignal): Endpoint => ({
  provider: 'cloudflare',
  stage,
  signal,
});

const account = (credential: Cloudflare, path: string) =>
  `${base}/accounts/${encodeURIComponent(credential.accountId)}${path}`;

type Init = Omit<RequestInit, 'headers'> & { headers?: Record<string, string> };

function request<T>(
  credential: Cloudflare,
  stage: string,
  path: string,
  init: Init,
  signal?: AbortSignal,
) {
  return json<Envelope<T>>(
    endpoint(stage, signal),
    account(credential, path),
    {
      ...init,
      headers: {
        Authorization: `Bearer ${credential.apiToken}`,
        ...(typeof init.body === 'string' && { 'Content-Type': 'application/json' }),
        ...init.headers,
      },
    },
    readCloudflareError,
  );
}

async function api<T>(
  credential: Cloudflare,
  stage: string,
  path: string,
  init: Init,
  signal?: AbortSignal,
) {
  return unwrap(await request<T>(credential, stage, path, init, signal), stage);
}

async function write(
  credential: Cloudflare,
  stage: string,
  path: string,
  init: Init,
  signal?: AbortSignal,
) {
  const envelope = await request(credential, stage, path, init, signal);
  if (envelope !== null) unwrap(envelope, stage);
}

function unwrap<T>(envelope: Envelope<T> | null, stage: string) {
  if (!envelope?.success) {
    const { code, message } = readCloudflareError(envelope, '');
    throw new DeployError({
      provider: 'cloudflare',
      stage,
      status: 200,
      code,
      message:
        message ||
        (envelope
          ? i18nT('deploy.cloudflare_said_it_was')
          : i18nT('deploy.cloudflare_returned_no_results')),
      retryable: false,
    });
  }
  return envelope.result;
}

export async function cloudflareAccounts(apiToken: string, signal: AbortSignal) {
  const envelope = await json<Envelope<{ id: string; name: string }[]>>(
    endpoint('accounts', signal),
    `${base}/accounts?per_page=50`,
    { headers: { Authorization: `Bearer ${apiToken}` } },
    readCloudflareError,
  );
  return unwrap(envelope, 'accounts').map(({ id, name }) => ({ id, name }));
}

export function cloudflareHash(path: string, content: Buffer) {
  return createHash('sha256')
    .update(content.toString('base64') + extname(path).slice(1))
    .digest('hex')
    .slice(0, 32);
}

async function subdomain(credential: Cloudflare, signal: AbortSignal) {
  const result = await api<{ subdomain: string }>(
    credential,
    'verify',
    '/workers/subdomain',
    {},
    signal,
  );
  if (!result?.subdomain)
    throw localFailure(
      'verify',
      i18nT('deploy.this_cloudflare_account_does'),

      'cloudflare',
    );
  return result.subdomain;
}

export function assetsConfig(files: SiteFile[], spa: boolean) {
  return {
    html_handling: 'auto-trailing-slash',
    not_found_handling: spa
      ? 'single-page-application'
      : files.some((file) => file.path === '404.html')
        ? '404-page'
        : 'none',
  };
}

export const cloudflare: Adapter<Cloudflare> = {
  async verify(credential, signal) {
    await subdomain(credential, signal);
  },

  async exists(credential, name, signal) {
    const scripts = await api<{ id: string }[]>(
      credential,
      'lookup',
      '/workers/scripts',
      {},
      signal,
    );
    return scripts.some((script) => script.id === name);
  },

  async deploy(credential, request, context) {
    const { signal } = context;
    const name = request.projectRef ?? request.name;
    const host = await subdomain(credential, signal);
    const manifest: Record<string, { hash: string; size: number }> = {};
    const byHash = new Map<string, SiteFile>();
    for (const file of request.files) {
      const hash = cloudflareHash(file.path, await fileContent(file));
      manifest[`/${file.path}`] = { hash, size: file.size };
      byHash.set(hash, file);
    }
    const script = `/workers/scripts/${encodeURIComponent(name)}`;
    const session = await api<{ jwt: string; buckets?: string[][] }>(
      credential,
      'upload',
      `${script}/assets-upload-session`,
      { method: 'POST', body: JSON.stringify({ manifest }) },
      signal,
    );
    let completion = session.jwt;
    const buckets = session.buckets ?? [];
    let uploaded = 0;
    const total = buckets.reduce((sum, bucket) => sum + bucket.length, 0);
    for (const bucket of buckets) {
      const form = new FormData();
      for (const hash of bucket) {
        const file = byHash.get(hash);
        if (!file) continue;
        const content = (await fileContent(file)).toString('base64');
        form.append(hash, new Blob([content], { type: mimeType(file.path) }), hash);
      }
      const response = await send(
        { ...endpoint('upload', signal), timeoutMs: 300_000 },
        `${account(credential, '/workers/assets/upload')}?base64=true`,
        { method: 'POST', headers: { Authorization: `Bearer ${session.jwt}` }, body: form },
        readCloudflareError,
      );
      const text = await response.text();
      const body = (text ? JSON.parse(text) : null) as Envelope<{ jwt?: string }> | null;
      if (body?.result?.jwt) completion = body.result.jwt;
      uploaded += bucket.length;
      context.progress(i18nT('deploy.upload_file', { value0: uploaded, value1: total }));
    }
    context.progress(i18nT('deploy.release_version'));
    const metadata = {
      assets: { jwt: completion, config: assetsConfig(request.files, request.spa) },
      compatibility_date: compatibilityDate,
    };
    const form = new FormData();
    form.append(
      'metadata',
      new Blob([JSON.stringify(metadata)], { type: 'application/json' }),
      'metadata.json',
    );
    const deployed = await api<{ id?: string; deployment_id?: string }>(
      credential,
      'publish',
      script,
      { method: 'PUT', body: form },
      signal,
    );
    await api(
      credential,
      'publish',
      `${script}/subdomain`,
      { method: 'POST', body: JSON.stringify({ enabled: true }) },
      signal,
    );
    const domains = await api<{ hostname: string; enabled?: boolean }[]>(
      credential,
      'domains',
      `/workers/domains?service=${encodeURIComponent(name)}`,
      {},
      signal,
    ).catch(() => []);
    const customDomains = inBindingOrder(
      domains.filter((domain) => domain.enabled !== false).map((domain) => domain.hostname),
      request.domainOrder,
    );
    return {
      projectRef: name,
      name,
      url: `https://${name}.${host}.workers.dev`,
      customDomain: customDomains.at(-1) ?? null,
      customDomains,
      deployId: deployed?.deployment_id ?? deployed?.id ?? null,
    };
  },

  async remove(credential, projectRef, signal) {
    try {
      await api(
        credential,
        'remove',
        `/workers/scripts/${encodeURIComponent(projectRef)}`,
        { method: 'DELETE' },
        signal,
      );
      return 'removed';
    } catch (error) {
      if (error instanceof DeployError && error.failure.status === 404) return 'missing';
      throw error;
    }
  },
};

export {
  api as cloudflareApi,
  base as cloudflareBase,
  unwrap as unwrapCloudflare,
  write as cloudflareWrite,
};

export type { Envelope as CloudflareEnvelope };
