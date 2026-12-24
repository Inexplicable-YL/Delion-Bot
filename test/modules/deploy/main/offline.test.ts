import { beforeEach, describe, expect, it } from 'vitest';
import { hostPorts } from '../../../../src/core/ports';
import type { SiteProvider } from '../../../../src/modules/deploy/contract';
import {
  CREDENTIALS_NAMESPACE,
  DEFAULT_NAMESPACE,
  saveCredential,
} from '../../../../src/modules/deploy/main/credentials';
import { prepareDeploy } from '../../../../src/modules/deploy/main/deploy';
import { republishSite, unpublishSite } from '../../../../src/modules/deploy/main/offline';
import {
  getSite,
  recordDeployment,
  setCustomDomain,
  setPendingDomains,
  setSiteTitle,
  unpublishedState,
} from '../../../../src/modules/deploy/main/registry';
import { provideTestHostPorts } from '../../../core/host-mock';
import { fakePlatform, jsonBody, memoryDatabase, respond } from './fake-platform';

const cloudflare = 'https://api.cloudflare.com/client/v4/accounts/acct-test';
const ok = (result: unknown) => ({ success: true, errors: [], result });
const signal = () => new AbortController().signal;

function site(provider: SiteProvider, projectRef: string) {
  return recordDeployment({
    provider,
    name: 'my-site',
    projectRef,
    url: 'https://my-site.example.app',
    customDomain: null,
    workspaceDir: '/workspace/site',
    projectId: null,
    sessionId: null,
    state: {
      status: 'ready',
      deployId: 'dpl_1',
      fileCount: 1,
      totalBytes: 10,
      ignored: [],
      findings: [],
      spa: false,
      deployedAt: '2026-12-16T00:00:00.000Z',
    },
  });
}

beforeEach(async () => {
  const db = memoryDatabase();
  provideTestHostPorts({ database: () => db });
  await hostPorts().secrets.remove(CREDENTIALS_NAMESPACE);
  await hostPorts().secrets.remove(DEFAULT_NAMESPACE);
  const accept = async () => {};
  await saveCredential(
    { provider: 'cloudflare', apiToken: 'fake-cloudflare-token', accountId: 'acct-test' },
    accept,
  );
  await saveCredential({ provider: 'netlify', token: 'fake-netlify-token' }, accept);
  await saveCredential({ provider: 'vercel', token: 'fake-vercel-token' }, accept);
  await saveCredential(
    { provider: 'edgeone', token: 'fake-edgeone-token', area: 'overseas' },
    accept,
  );
});

describe('unpublishSite', () => {
  it('takes a Cloudflare Worker off workers.dev and its domains, then puts both back', async () => {
    const worker = site('cloudflare', 'my-site');
    const platform = fakePlatform()
      .on(
        'GET',
        `${cloudflare}/workers/domains?service=my-site`,
        ok([{ id: 'dom-1', hostname: 'www.example.test', zone_id: 'zone-1', service: 'my-site' }]),
      )
      .on('POST', `${cloudflare}/workers/scripts/my-site/subdomain`, ok({ enabled: false }))
      .on('DELETE', `${cloudflare}/workers/domains/dom-1`, undefined);

    const result = await unpublishSite(worker.id, signal());

    expect(result.message).toContain('撤销发布');
    expect(platform.pending()).toEqual([]);
    expect(jsonBody(platform.calls[1]!)).toEqual({ enabled: false, previews_enabled: false });
    expect(getSite(worker.id).unpublishedAt).not.toBeNull();
    expect(unpublishedState(worker.id)?.domains).toEqual([
      { hostname: 'www.example.test', zoneId: 'zone-1' },
    ]);
    expect(getSite(worker.id).unpublishedDomains).toEqual(['www.example.test']);

    platform
      .on('POST', `${cloudflare}/workers/scripts/my-site/subdomain`, ok({ enabled: true }))
      .on('PUT', `${cloudflare}/workers/domains`, ok({ id: 'dom-2' }));
    const back = await republishSite(worker.id, signal());

    expect(back.warning).toBeUndefined();
    expect(platform.pending()).toEqual([]);
    expect(jsonBody(platform.calls[3]!)).toEqual({ enabled: true, previews_enabled: true });
    expect(jsonBody(platform.calls[4]!)).toEqual({
      hostname: 'www.example.test',
      service: 'my-site',
      zone_id: 'zone-1',
    });
    expect(getSite(worker.id).unpublishedAt).toBeNull();
    expect(getSite(worker.id).unpublishedDomains).toEqual([]);
  });

  it('changes nothing when Cloudflare refuses to turn off workers.dev', async () => {
    const worker = site('cloudflare', 'my-site');
    const platform = fakePlatform()
      .on(
        'GET',
        `${cloudflare}/workers/domains?service=my-site`,
        ok([{ id: 'dom-1', hostname: 'www.example.test', zone_id: 'zone-1' }]),
      )
      .on('POST', `${cloudflare}/workers/scripts/my-site/subdomain`, () => ({
        success: false,
        errors: [],
      }));

    await expect(unpublishSite(worker.id, signal())).rejects.toThrow('没有给出原因');

    expect(platform.pending()).toEqual([]);
    expect(platform.calls.map((call) => call.method)).toEqual(['GET', 'POST']);
    expect(getSite(worker.id).unpublishedAt).toBeNull();
  });

  it('turns workers.dev back on and binds detached domains again when a detach fails', async () => {
    const worker = site('cloudflare', 'my-site');
    const platform = fakePlatform()
      .on(
        'GET',
        `${cloudflare}/workers/domains?service=my-site`,
        ok([
          { id: 'dom-1', hostname: 'a.example.test', zone_id: 'zone-1' },
          { id: 'dom-2', hostname: 'b.example.test', zone_id: 'zone-1' },
        ]),
      )
      .on('POST', `${cloudflare}/workers/scripts/my-site/subdomain`, ok({ enabled: false }))
      .on('DELETE', `${cloudflare}/workers/domains/dom-1`, ok(null))
      .on('DELETE', `${cloudflare}/workers/domains/dom-2`, () => ({
        success: false,
        errors: [{ code: 10000, message: 'Authentication error' }],
      }))
      .on('PUT', `${cloudflare}/workers/domains`, ok({ id: 'dom-3' }))
      .on('POST', `${cloudflare}/workers/scripts/my-site/subdomain`, ok({ enabled: true }));

    await expect(unpublishSite(worker.id, signal())).rejects.toThrow('Authentication error');

    expect(platform.pending()).toEqual([]);
    expect(jsonBody(platform.calls[4]!)).toMatchObject({ hostname: 'a.example.test' });
    expect(jsonBody(platform.calls[5]!)).toEqual({ enabled: true, previews_enabled: true });
    expect(getSite(worker.id).unpublishedAt).toBeNull();
  });

  it('marks the site offline with what is left to restore when putting it back fails too', async () => {
    const worker = site('cloudflare', 'my-site');
    const platform = fakePlatform()
      .on(
        'GET',
        `${cloudflare}/workers/domains?service=my-site`,
        ok([
          { id: 'dom-1', hostname: 'a.example.test', zone_id: 'zone-1' },
          { id: 'dom-2', hostname: 'b.example.test', zone_id: 'zone-1' },
        ]),
      )
      .on('POST', `${cloudflare}/workers/scripts/my-site/subdomain`, ok({ enabled: false }))
      .on('DELETE', `${cloudflare}/workers/domains/dom-1`, undefined)
      .on('DELETE', `${cloudflare}/workers/domains/dom-2`, () => respond({ errors: [] }, 500))
      .on('PUT', `${cloudflare}/workers/domains`, () => respond({ errors: [] }, 500));

    const failure = unpublishSite(worker.id, signal());
    await expect(failure).rejects.toThrow('恢复上线');
    await expect(failure).rejects.toThrow('a.example.test 已解绑');

    expect(platform.pending()).toEqual([]);
    expect(getSite(worker.id).unpublishedAt).not.toBeNull();
    expect(unpublishedState(worker.id)?.domains).toEqual([
      { hostname: 'a.example.test', zoneId: 'zone-1' },
    ]);
  });

  it('forgets custom and waiting domains that are no longer bound, and warns about one that will not bind again', async () => {
    const worker = site('cloudflare', 'my-site');
    setCustomDomain(worker.id, 'gone.example.test');
    setPendingDomains(worker.id, [
      { domain: 'stale.example.test', state: 'pending' },
      { domain: 'www.example.test', state: 'certificate' },
    ]);
    const platform = fakePlatform()
      .on(
        'GET',
        `${cloudflare}/workers/domains?service=my-site`,
        ok([{ id: 'dom-1', hostname: 'www.example.test', zone_id: 'zone-1' }]),
      )
      .on('POST', `${cloudflare}/workers/scripts/my-site/subdomain`, ok({ enabled: false }))
      .on('DELETE', `${cloudflare}/workers/domains/dom-1`, undefined);

    await unpublishSite(worker.id, signal());
    expect(getSite(worker.id).customDomain).toBeNull();
    expect(getSite(worker.id).pendingDomains).toEqual([
      { domain: 'www.example.test', state: 'certificate' },
    ]);

    platform
      .on('POST', `${cloudflare}/workers/scripts/my-site/subdomain`, ok({ enabled: true }))
      .on('PUT', `${cloudflare}/workers/domains`, () => ({
        success: false,
        errors: [{ code: 100117, message: 'Hostname already has externally managed DNS records' }],
      }));
    const back = await republishSite(worker.id, signal());

    expect(platform.pending()).toEqual([]);
    expect(back.warning).toContain('www.example.test（Hostname already has externally managed');
    expect(getSite(worker.id).unpublishedAt).toBeNull();
  });

  it('disables and enables a Netlify site, and pauses and unpauses a Vercel project', async () => {
    const netlify = site('netlify', 'site-1');
    const vercel = site('vercel', 'prj_1');
    const platform = fakePlatform()
      .on(
        'PUT',
        'https://api.netlify.com/api/v1/sites/site-1/disable?reason=Unpublished%20in%20Nisyro',
        undefined,
      )
      .on('POST', 'https://api.vercel.com/v1/projects/prj_1/pause', undefined);

    await unpublishSite(netlify.id, signal());
    await unpublishSite(vercel.id, signal());
    expect(platform.pending()).toEqual([]);
    expect(getSite(netlify.id).unpublishedAt).not.toBeNull();
    expect(getSite(vercel.id).unpublishedAt).not.toBeNull();

    platform
      .on('PUT', 'https://api.netlify.com/api/v1/sites/site-1/enable', undefined)
      .on('POST', 'https://api.vercel.com/v1/projects/prj_1/unpause', undefined);
    await republishSite(netlify.id, signal());
    await republishSite(vercel.id, signal());
    expect(platform.pending()).toEqual([]);
    expect(getSite(netlify.id).unpublishedAt).toBeNull();
    expect(getSite(vercel.id).unpublishedAt).toBeNull();
  });

  it('refuses EdgeOne without calling the platform and keeps offline sites from updating', async () => {
    const pages = site('edgeone', 'pages-1');
    const platform = fakePlatform();
    await expect(unpublishSite(pages.id, signal())).rejects.toThrow('只能删除');
    expect(platform.calls).toEqual([]);

    const netlify = site('netlify', 'site-1');
    platform.on('PUT', /\/sites\/site-1\/disable/, undefined);
    await unpublishSite(netlify.id, signal());
    await expect(
      prepareDeploy(
        { path: '/workspace/site', projectName: 'my-site', siteId: netlify.id },
        ['/workspace/site'],
        signal(),
        () => {},
      ),
    ).rejects.toThrow('恢复上线');
  });
});

describe('setSiteTitle', () => {
  it('keeps a display name apart from the platform name', () => {
    const netlify = site('netlify', 'site-1');
    expect(setSiteTitle(netlify.id, '林安的主页')).toMatchObject({
      name: 'my-site',
      title: '林安的主页',
    });
    expect(setSiteTitle(netlify.id, 'my-site').title).toBeNull();
  });
});
