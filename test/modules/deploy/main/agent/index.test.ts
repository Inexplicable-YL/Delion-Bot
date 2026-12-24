import { beforeEach, expect, it, vi } from 'vitest';
import { ToolError } from '../../../../../src/core/capabilities/domain-tools';
import { hostPorts } from '../../../../../src/core/ports';
import { provideTestHostPorts } from '../../../../core/host-mock';
import { deployDomain } from '../../../../../src/modules/deploy/main/agent';
import {
  CREDENTIALS_NAMESPACE,
  saveCertificateKey,
  saveCredential,
} from '../../../../../src/modules/deploy/main/credentials';
import { recentCheck } from '../../../../../src/modules/deploy/main/domains';
import { recordDeployment, type Deployment } from '../../../../../src/modules/deploy/main/registry';
import { memoryDatabase } from '../fake-platform';

vi.mock('../../../../../src/modules/deploy/main/domains', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../src/modules/deploy/main/domains')>()),
  recentCheck: vi.fn(() => null),
}));

const deployment: Deployment = {
  provider: 'vercel',
  name: 'my-site',
  projectRef: 'prj_1',
  url: 'https://my-site.vercel.app',
  customDomain: null,
  workspaceDir: '/workspace/site',
  projectId: null,
  sessionId: 'session-1',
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
};

function card(siteId: string) {
  const { confirmation } = deployDomain.commands.site_delete;
  if (!confirmation) throw new Error('site_delete has no confirmation card');
  return confirmation({ siteId });
}

beforeEach(async () => {
  const db = memoryDatabase();
  provideTestHostPorts({ database: () => db });
  await hostPorts().secrets.remove(CREDENTIALS_NAMESPACE);
  vi.mocked(recentCheck).mockReturnValue(null);
});

it('marks site_delete as a restricted write and names the site on its confirmation card', () => {
  expect(deployDomain.commands.site_delete.effect).toBe('restrictedWrite');
  const site = recordDeployment(deployment);
  expect(card(site.id).fields.map((field) => field.value)).toEqual(
    expect.arrayContaining([site.name, 'Vercel', site.url]),
  );

  const custom = recordDeployment({
    ...deployment,
    projectRef: 'prj_2',
    customDomain: 'www.example.test',
  });
  expect(card(custom.id).fields).toContainEqual({
    label: '网址',
    value: 'https://www.example.test',
  });
});

it('refuses to build a card for an unknown or malformed site id', () => {
  expect(() => card('6f1c1d36-1f1e-4a49-9d1c-8a2b7a3e5c11')).toThrow(ToolError);
  expect(() => card('nope')).toThrow();
});

it('asks before binding a domain and adds the filing line only for EdgeOne', () => {
  const { effect, confirmation } = deployDomain.commands.site_domain_bind;
  expect(effect).toBe('restrictedWrite');
  if (!confirmation) throw new Error('site_domain_bind has no confirmation card');
  const vercel = recordDeployment(deployment);
  const edgeone = recordDeployment({ ...deployment, provider: 'edgeone', projectRef: 'pages-1' });

  const labels = (siteId: string) =>
    confirmation({ siteId, apex: 'Example.test', subdomain: 'Blog' }).fields.map(
      (field) => field.label,
    );

  expect(
    confirmation({ siteId: vercel.id, apex: 'example.test', subdomain: 'blog' }).fields,
  ).toContainEqual({ label: '域名', value: 'blog.example.test' });
  expect(
    confirmation({ siteId: vercel.id, apex: 'example.test', subdomain: '@' }).fields,
  ).toContainEqual({ label: '域名', value: 'example.test' });
  expect(labels(vercel.id)).not.toContain('备案');
  expect(labels(edgeone.id)).toEqual(expect.arrayContaining(['备案', '证书']));
  expect(() =>
    confirmation({ siteId: vercel.id, apex: 'example.test', subdomain: 'not a name' }),
  ).toThrow();
});

it('puts a conflict that needs the user’s word first and says when the certificate is applied for automatically', async () => {
  const { confirmation } = deployDomain.commands.site_domain_bind;
  if (!confirmation) throw new Error('site_domain_bind has no confirmation card');
  await saveCredential(
    { provider: 'edgeone', token: 'fake-edgeone-token', area: 'global' },
    async () => {},
  );
  const edgeone = recordDeployment({ ...deployment, provider: 'edgeone', projectRef: 'pages-1' });
  const target = { siteId: edgeone.id, apex: 'example.dev', subdomain: 'test3' };
  const certificate = () =>
    confirmation(target).fields.find((field) => field.label === '证书')?.value;

  const manual = certificate();
  expect(manual).toBeTruthy();

  await saveCertificateKey(
    { provider: 'edgeone', secretId: 'fake-secret-id', secretKey: 'fake-secret-key' },
    async () => [],
  );
  expect(certificate()).toBeTruthy();
  expect(certificate()).not.toBe(manual);

  vi.mocked(recentCheck).mockReturnValue({
    domain: 'test3.example.dev',
    checked: ['Nisyro 里登记的网站'],
    conflicts: [{ blocking: false, ask: true, message: '后缀 .dev 多半做不了工信部备案。' }],
  });
  const fields = confirmation(target).fields;
  expect(fields[0]).toEqual({ label: '请先确认', value: '后缀 .dev 多半做不了工信部备案。' });
  expect(fields.map((field) => field.label)).not.toContain('备案');
  expect(fields.filter((field) => field.value === fields[0]!.value)).toHaveLength(1);
});
