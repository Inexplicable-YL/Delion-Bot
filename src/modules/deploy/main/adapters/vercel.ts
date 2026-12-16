import { createHash } from 'node:crypto';
import type { Credential } from '../credentials';
import { DeployError } from '../errors';
import { json, send, wait, type Endpoint, type ErrorReader } from '../http';
import { fileContent } from '../site-files';
import { pool, type Adapter } from './types';

type Vercel = Credential<'vercel'>;

const base = 'https://api.vercel.com';

export const readVercelError: ErrorReader = (body, text) => {
  const error = (body as { error?: { code?: string; message?: string } } | null)?.error;
  return { code: error?.code ?? null, message: error?.message ?? text };
};

const endpoint = (stage: string, signal?: AbortSignal): Endpoint => ({
  provider: 'vercel',
  stage,
  signal,
});

const url = (credential: Vercel, path: string) =>
  `${base}${path}${credential.teamId ? `${path.includes('?') ? '&' : '?'}teamId=${encodeURIComponent(credential.teamId)}` : ''}`;

const auth = (credential: Vercel, extra: Record<string, string> = {}) => ({
  Authorization: `Bearer ${credential.token}`,
  ...extra,
});

interface Deployment {
  id: string;
  url: string;
  readyState: string;
  projectId?: string;
  alias?: string[];
  errorCode?: string;
  errorMessage?: string;
}

export const vercelSpaConfig = JSON.stringify({
  rewrites: [{ source: '/(.*)', destination: '/index.html' }],
});

export const vercel: Adapter<Vercel> = {
  async verify(credential, signal) {
    await json(
      endpoint('verify', signal),
      url(credential, '/v2/user'),
      { headers: auth(credential) },
      readVercelError,
    );
  },

  async exists(credential, name, signal) {
    try {
      await json(
        endpoint('lookup', signal),
        url(credential, `/v9/projects/${encodeURIComponent(name)}`),
        { headers: auth(credential) },
        readVercelError,
      );
      return true;
    } catch (error) {
      if (error instanceof DeployError && error.failure.status === 404) return false;
      throw error;
    }
  },

  async deploy(credential, request, context) {
    const { signal } = context;
    const pollMs = context.pollMs ?? 3_000;
    const entries = await Promise.all(
      request.files.map(async (file) => {
        const content = await fileContent(file);
        return { file, content, sha: createHash('sha1').update(content).digest('hex') };
      }),
    );
    const unique = [...new Map(entries.map((entry) => [entry.sha, entry])).values()];
    let done = 0;
    await pool(unique, 6, async ({ content, sha }) => {
      await send(
        { ...endpoint('upload', signal), timeoutMs: 300_000 },
        url(credential, '/v2/files'),
        {
          method: 'POST',
          headers: auth(credential, {
            'Content-Type': 'application/octet-stream',
            'x-vercel-digest': sha,
          }),
          body: new Uint8Array(content),
        },
        readVercelError,
      );
      context.progress(`上传文件 ${++done}/${unique.length}`);
    });
    let deployment = await json<Deployment>(
      endpoint('deploy', signal),
      url(credential, '/v13/deployments'),
      {
        method: 'POST',
        headers: auth(credential, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          name: request.name,
          ...(request.projectRef && { project: request.projectRef }),
          target: 'production',
          files: entries.map(({ file, sha }) => ({ file: file.path, sha, size: file.size })),
          projectSettings: {
            framework: null,
            buildCommand: null,
            outputDirectory: null,
            installCommand: null,
            devCommand: null,
          },
        }),
      },
      readVercelError,
    );
    context.progress('等待平台发布');
    while (!['READY', 'ERROR', 'CANCELED'].includes(deployment.readyState)) {
      await wait(pollMs, signal);
      deployment = await json<Deployment>(
        endpoint('poll', signal),
        url(credential, `/v13/deployments/${encodeURIComponent(deployment.id)}`),
        { headers: auth(credential) },
        readVercelError,
      );
    }
    if (deployment.readyState !== 'READY')
      throw new DeployError({
        provider: 'vercel',
        stage: 'deploy',
        status: null,
        code: deployment.errorCode ?? deployment.readyState,
        message: deployment.errorMessage ?? `Vercel readyState: ${deployment.readyState}`,
        retryable: false,
      });
    const aliases = deployment.alias ?? [];
    const own = aliases.find((alias) => alias.endsWith('.vercel.app'));
    const custom = aliases.find((alias) => !alias.endsWith('.vercel.app'));
    return {
      projectRef: deployment.projectId ?? request.projectRef ?? request.name,
      name: request.name,
      url: `https://${own ?? deployment.url}`,
      customDomain: custom ?? null,
      deployId: deployment.id,
    };
  },

  async remove(credential, projectRef, signal) {
    try {
      await send(
        endpoint('remove', signal),
        url(credential, `/v9/projects/${encodeURIComponent(projectRef)}`),
        { method: 'DELETE', headers: auth(credential) },
        readVercelError,
      );
      return 'removed';
    } catch (error) {
      if (error instanceof DeployError && error.failure.status === 404) return 'missing';
      throw error;
    }
  },
};
