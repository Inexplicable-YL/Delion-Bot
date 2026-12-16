import { describe, expect, it, vi } from 'vitest';

const openExternal = vi.hoisted(() => vi.fn(async (_url: string) => {}));
vi.mock('electron', () => ({ shell: { openExternal } }));

const { openTokenPage } = await import('../../../../src/modules/deploy/main/token-pages');

type Input = Parameters<typeof openTokenPage>[0];

async function opened(input: Input) {
  openExternal.mockClear();
  await openTokenPage(input);
  expect(openExternal).toHaveBeenCalledTimes(1);
  return new URL(openExternal.mock.calls[0]![0]);
}

describe('openTokenPage', () => {
  it('opens a fixed https page on each platform’s own dashboard', async () => {
    const cases: [Input, string][] = [
      [{ provider: 'cloudflare', site: 'global' }, 'dash.cloudflare.com'],
      [{ provider: 'netlify', site: 'global' }, 'app.netlify.com'],
      [{ provider: 'vercel', site: 'china' }, 'vercel.com'],
      [{ provider: 'edgeone', site: 'global' }, 'console.tencentcloud.com'],
      [{ provider: 'edgeone', site: 'china' }, 'console.cloud.tencent.com'],
    ];
    for (const [input, host] of cases) {
      const url = await opened(input);
      expect(url.protocol).toBe('https:');
      expect(url.host).toBe(host);
    }
  });

  it('prefills the Cloudflare token form with the permissions publishing needs', async () => {
    const url = await opened({ provider: 'cloudflare', site: 'global' });
    expect(url.pathname).toBe('/profile/api-tokens');
    expect(JSON.parse(url.searchParams.get('permissionGroupKeys')!)).toEqual([
      { key: 'workers_scripts', type: 'edit' },
      { key: 'account_settings', type: 'read' },
    ]);
    expect(url.searchParams.get('accountId')).toBe('*');
    expect(url.searchParams.get('zoneId')).toBe('all');
  });
});
