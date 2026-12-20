import { mkdtemp, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, expect, it } from 'vitest';
import type { DeployedSite } from '../../../../src/modules/deploy/contract';
import {
  forgetThumbnails,
  readThumbnail,
  thumbnailAddress,
  thumbnailName,
  writeThumbnail,
} from '../../../../src/modules/deploy/main/thumbnail-files';
import { provideTestHostPorts } from '../../../core/host-mock';

let userData = '';

const site = (overrides: Partial<DeployedSite> = {}): DeployedSite => ({
  id: '0b9f3c1e-6d2a-4b7e-9c1f-2a3b4c5d6e7f',
  provider: 'netlify',
  name: 'my-site',
  projectRef: 'site-1',
  url: 'https://my-site.netlify.app',
  customDomain: null,
  pendingDomains: [],
  title: null,
  unpublishedAt: null,
  unpublishedDomains: [],
  workspaceDir: '/workspace/site',
  projectId: null,
  sessionId: null,
  lastState: {
    status: 'ready',
    deployId: 'dep-1',
    fileCount: 1,
    totalBytes: 10,
    ignored: [],
    findings: [],
    spa: false,
    deployedAt: '2026-12-17T00:00:00.000Z',
  },
  createdAt: '2026-12-17T00:00:00.000Z',
  updatedAt: '2026-12-17T00:00:00.000Z',
  ...overrides,
});

const access = (kind: 'preview' | 'restricted' | 'public') => ({
  kind,
  note: '',
  checked: true,
  checkedAt: '2026-12-17T00:00:00.000Z',
});

beforeEach(async () => {
  userData = await mkdtemp(join(tmpdir(), 'nisyro-thumbnails-'));
  provideTestHostPorts({ paths: { userData: () => userData } });
});

it('captures the address visitors open and skips sites visitors cannot open directly', () => {
  expect(thumbnailAddress(site())).toBe('https://my-site.netlify.app');
  expect(thumbnailAddress(site({ customDomain: 'test1.example.com' }))).toBe(
    'https://test1.example.com',
  );
  const preview = site({ lastState: { ...site().lastState, access: access('preview') } });
  expect(thumbnailAddress(preview)).toBeNull();
  expect(thumbnailAddress({ ...preview, customDomain: 'test1.example.com' })).toBe(
    'https://test1.example.com',
  );
  expect(
    thumbnailAddress(site({ lastState: { ...site().lastState, access: access('restricted') } })),
  ).toBeNull();
});

it('names a new picture after each deploy or address change and keeps one per site', async () => {
  const first = site();
  const redeployed = site({
    lastState: { ...first.lastState, deployedAt: '2026-12-17T01:00:00.000Z' },
  });
  const other = site({ id: '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f' });
  const firstName = thumbnailName(first, 'https://my-site.netlify.app');
  const redeployedName = thumbnailName(redeployed, 'https://my-site.netlify.app');
  expect(redeployedName).not.toBe(firstName);
  expect(thumbnailName(first, 'https://test1.example.com')).not.toBe(firstName);

  await writeThumbnail(first.id, firstName, new Uint8Array([1]));
  await writeThumbnail(other.id, thumbnailName(other, other.url), new Uint8Array([2]));
  await writeThumbnail(first.id, redeployedName, new Uint8Array([3]));

  expect(await readThumbnail(firstName)).toBeNull();
  expect([...(await readThumbnail(redeployedName))!]).toEqual([3]);
  await forgetThumbnails(first.id);
  expect(await readdir(join(userData, 'site-thumbnails'))).toEqual([
    thumbnailName(other, other.url),
  ]);
});
