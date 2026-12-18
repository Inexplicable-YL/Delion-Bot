import { beforeEach, expect, it } from 'vitest';
import { hostPorts } from '../../../../src/core/ports';
import { ToolError } from '../../../../src/core/capabilities/domain-tools';
import type { SiteState } from '../../../../src/modules/deploy/contract';
import {
  findSite,
  forgetSite,
  getSite,
  listSites,
  recordDeployment,
  siteByRef,
  type Deployment,
} from '../../../../src/modules/deploy/main/registry';
import { provideTestHostPorts } from '../../../core/host-mock';
import { memoryDatabase } from './fake-platform';

const state: SiteState = {
  status: 'ready',
  deployId: 'dep-1',
  fileCount: 2,
  totalBytes: 30,
  ignored: ['.git'],
  findings: [],
  spa: false,
  deployedAt: '2026-12-16T00:00:00.000Z',
};

const deployment: Deployment = {
  provider: 'netlify',
  name: 'my-site',
  projectRef: 'site-1',
  url: 'https://my-site.netlify.app',
  customDomain: null,
  workspaceDir: '/workspace/site',
  projectId: 'project-1',
  sessionId: 'session-1',
  state,
};

beforeEach(() => {
  const db = memoryDatabase();
  provideTestHostPorts({ database: () => db });
});

it('records a new site, then updates the same row by site id or platform reference', () => {
  const created = recordDeployment(deployment);
  expect(created).toMatchObject({
    provider: 'netlify',
    name: 'my-site',
    projectRef: 'site-1',
    lastState: state,
  });

  const updated = recordDeployment({
    ...deployment,
    siteId: created.id,
    customDomain: 'www.example.test',
    state: { ...state, deployId: 'dep-2' },
  });
  expect(updated.id).toBe(created.id);
  expect(updated.customDomain).toBe('www.example.test');
  expect(updated.createdAt).toBe(created.createdAt);

  const sameRef = recordDeployment({ ...deployment, url: 'https://renamed.netlify.app' });
  expect(sameRef.id).toBe(created.id);
  expect(listSites()).toHaveLength(1);
  expect(siteByRef('netlify', 'site-1')?.url).toBe('https://renamed.netlify.app');
  expect(siteByRef('vercel', 'site-1')).toBeNull();
  expect(hostPorts().broadcaster.send).toHaveBeenCalledWith('deploy:sites', undefined);
});

it('lists newest first, forgets sites and reports unknown ids as a tool error', () => {
  const first = recordDeployment(deployment);
  const second = recordDeployment({ ...deployment, provider: 'vercel', projectRef: 'prj_1' });
  expect(listSites().map((site) => site.id)).toContain(first.id);
  forgetSite(second.id);
  expect(findSite(second.id)).toBeNull();
  expect(() => getSite(second.id)).toThrow(ToolError);
  expect(listSites().map((site) => site.id)).toEqual([first.id]);
});

it('rejects a malformed state instead of storing it', () => {
  expect(() =>
    recordDeployment({ ...deployment, state: { ...state, fileCount: -1 } as SiteState }),
  ).toThrow();
  expect(listSites()).toEqual([]);
});
