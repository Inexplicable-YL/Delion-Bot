import { describe, expect, it } from 'vitest';
import {
  assetsConfig,
  cloudflare,
  cloudflareAccounts,
  cloudflareHash,
} from '../../../../../src/modules/deploy/main/adapters/cloudflare';
import { DeployError } from '../../../../../src/modules/deploy/main/errors';
import { context, fakePlatform, file, jsonBody } from '../fake-platform';

const credential = { apiToken: 'fake-cloudflare-token', accountId: 'acct-test' };
const api = 'https://api.cloudflare.com/client/v4/accounts/acct-test';
const ok = (result: unknown) => ({ success: true, errors: [], result });
const index = file('index.html', '<h1>hi</h1>');
const script = file('assets/app.js', 'console.log(1)');
const hashes = {
  index: '81f20b8a74d6ef9cdfa6039a9db5e33a',
  script: '3a4f3930981170a09dc3cefa7326ee40',
};

it('hashes base64 content plus extension into 32 hex characters', () => {
  expect(cloudflareHash(index.path, index.content!)).toBe(hashes.index);
  expect(cloudflareHash(script.path, script.content!)).toBe(hashes.script);
});

it('picks the not-found handling from the site shape', () => {
  expect(assetsConfig([index], true).not_found_handling).toBe('single-page-application');
  expect(assetsConfig([index, file('404.html', 'x')], false).not_found_handling).toBe('404-page');
  expect(assetsConfig([index], false)).toEqual({
    html_handling: 'auto-trailing-slash',
    not_found_handling: 'none',
  });
});

describe('deploy', () => {
  it('uploads missing buckets, publishes the script and reads back the custom domain', async () => {
    const platform = fakePlatform()
      .on('GET', `${api}/workers/subdomain`, ok({ subdomain: 'demo' }))
      .on(
        'POST',
        `${api}/workers/scripts/my-site/assets-upload-session`,
        ok({ jwt: 'upload-jwt', buckets: [[hashes.index], [hashes.script]] }),
      )
      .on('POST', `${api}/workers/assets/upload?base64=true`, ok({}))
      .on('POST', `${api}/workers/assets/upload?base64=true`, ok({ jwt: 'completion-jwt' }))
      .on('PUT', `${api}/workers/scripts/my-site`, ok({ id: 'my-site', deployment_id: 'dep-1' }))
      .on('POST', `${api}/workers/scripts/my-site/subdomain`, ok({ enabled: true }))
      .on(
        'GET',
        `${api}/workers/domains?service=my-site`,
        ok([{ hostname: 'old.example.test', enabled: false }, { hostname: 'www.example.test' }]),
      );
    const run = context();

    const result = await cloudflare.deploy(
      credential,
      { name: 'my-site', files: [index, script], spa: false, projectRef: null },
      run,
    );

    expect(result).toEqual({
      projectRef: 'my-site',
      name: 'my-site',
      url: 'https://my-site.demo.workers.dev',
      customDomain: 'www.example.test',
      customDomains: ['www.example.test'],
      deployId: 'dep-1',
    });
    expect(platform.pending()).toEqual([]);
    const [, session, firstUpload, , publish] = platform.calls;
    expect(session!.headers.authorization).toBe('Bearer fake-cloudflare-token');
    expect(jsonBody(session!)).toEqual({
      manifest: {
        '/index.html': { hash: hashes.index, size: 11 },
        '/assets/app.js': { hash: hashes.script, size: 14 },
      },
    });
    expect(firstUpload!.headers.authorization).toBe('Bearer upload-jwt');
    const uploaded = firstUpload!.body as FormData;
    expect(await (uploaded.get(hashes.index) as Blob).text()).toBe(
      index.content!.toString('base64'),
    );
    const metadata = JSON.parse(
      await ((publish!.body as FormData).get('metadata') as Blob).text(),
    ) as Record<string, unknown>;
    expect(metadata).toEqual({
      assets: {
        jwt: 'completion-jwt',
        config: { html_handling: 'auto-trailing-slash', not_found_handling: 'none' },
      },
      compatibility_date: '2025-09-01',
    });
    expect(run.stages).toEqual(['上传文件 1/2', '上传文件 2/2', '发布版本']);
  });

  it('uses the session token as the completion token when nothing needs uploading', async () => {
    const platform = fakePlatform()
      .on('GET', `${api}/workers/subdomain`, ok({ subdomain: 'demo' }))
      .on('POST', /assets-upload-session$/, ok({ jwt: 'already-complete', buckets: [] }))
      .on('PUT', `${api}/workers/scripts/my-site`, ok({ id: 'my-site' }))
      .on('POST', /\/subdomain$/, ok({}))
      .on('GET', /\/workers\/domains/, () => new Response('boom', { status: 500 }));

    const result = await cloudflare.deploy(
      credential,
      { name: 'ignored', files: [index], spa: true, projectRef: 'my-site' },
      context(),
    );

    const metadata = JSON.parse(
      await ((platform.calls[2]!.body as FormData).get('metadata') as Blob).text(),
    ) as { assets: { jwt: string; config: { not_found_handling: string } } };
    expect(metadata.assets.jwt).toBe('already-complete');
    expect(metadata.assets.config.not_found_handling).toBe('single-page-application');
    expect(result.customDomain).toBeNull();
    expect(result.deployId).toBe('my-site');
  });
});

it('refuses an account without a workers.dev subdomain', async () => {
  fakePlatform().on('GET', `${api}/workers/subdomain`, ok({ subdomain: '' }));
  await expect(cloudflare.verify(credential, new AbortController().signal)).rejects.toThrow(
    'workers.dev',
  );
});

it('passes Cloudflare error envelopes through, including on HTTP 200', async () => {
  fakePlatform()
    .on(
      'GET',
      `${api}/workers/subdomain`,
      () =>
        new Response(
          JSON.stringify({
            success: false,
            errors: [{ code: 10000, message: 'Authentication error' }],
          }),
          { status: 403 },
        ),
    )
    .on('GET', `${api}/workers/scripts`, {
      success: false,
      errors: [{ code: 10007, message: 'Not allowed' }],
      result: null,
    });
  const signal = new AbortController().signal;
  await expect(cloudflare.verify(credential, signal)).rejects.toMatchObject({
    failure: { status: 403, code: '10000', message: 'Authentication error', retryable: false },
  });
  const error = await cloudflare.exists(credential, 'x', signal).catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(DeployError);
  expect((error as DeployError).failure).toMatchObject({ status: 200, code: '10007' });
});

it('looks up existing scripts by name and treats a missing script as already removed', async () => {
  const signal = new AbortController().signal;
  fakePlatform()
    .on('GET', `${api}/workers/scripts`, ok([{ id: 'taken' }]))
    .on('GET', `${api}/workers/scripts`, ok([]))
    .on(
      'DELETE',
      `${api}/workers/scripts/gone`,
      () =>
        new Response(
          JSON.stringify({ success: false, errors: [{ code: 10007, message: 'not found' }] }),
          { status: 404 },
        ),
    )
    .on('DELETE', `${api}/workers/scripts/live`, ok(null));
  expect(await cloudflare.exists(credential, 'taken', signal)).toBe(true);
  expect(await cloudflare.exists(credential, 'taken', signal)).toBe(false);
  expect(await cloudflare.remove(credential, 'gone', signal)).toBe('missing');
  expect(await cloudflare.remove(credential, 'live', signal)).toBe('removed');
});

it('lists the accounts a token can read, keeping only id and name', async () => {
  const accounts = 'https://api.cloudflare.com/client/v4/accounts?per_page=50';
  const signal = new AbortController().signal;
  const platform = fakePlatform()
    .on('GET', accounts, {
      ...ok([
        {
          id: 'acct-1',
          name: 'Personal',
          type: 'standard',
          settings: { enforce_twofactor: false },
          created_on: '2024-01-01T00:00:00Z',
        },
        { id: 'acct-2', name: 'Team', type: 'enterprise' },
      ]),
      result_info: { page: 1, per_page: 50, count: 2, total_count: 2 },
    })
    .on(
      'GET',
      accounts,
      () =>
        new Response(
          JSON.stringify({
            success: false,
            errors: [{ code: 1000, message: 'Invalid API Token' }],
          }),
          { status: 401 },
        ),
    );

  expect(await cloudflareAccounts('fake-cloudflare-token', signal)).toEqual([
    { id: 'acct-1', name: 'Personal' },
    { id: 'acct-2', name: 'Team' },
  ]);
  expect(platform.calls[0]!.headers.authorization).toBe('Bearer fake-cloudflare-token');
  await expect(cloudflareAccounts('bad-token', signal)).rejects.toMatchObject({
    failure: {
      provider: 'cloudflare',
      stage: 'accounts',
      status: 401,
      message: 'Invalid API Token',
    },
  });
});
