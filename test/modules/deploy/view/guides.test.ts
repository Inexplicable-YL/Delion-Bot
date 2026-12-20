import { describe, expect, it } from 'vitest';
import { certificateActions } from '../../../../src/modules/deploy/contract';
import { permissionNames } from '../../../../src/modules/deploy/main/permissions';
import { certificateKeyGuides, guides } from '../../../../src/modules/deploy/view/guides';
import { translate } from '../../../../src/core/protocol/i18n';

const localized = (id: string) => translate('zh-CN', id);

const providers = {
  cloudflareScripts: 'cloudflare',
  cloudflareZones: 'cloudflare',
  cloudflareRoutes: 'cloudflare',
  netlifyOwner: 'netlify',
  vercelScope: 'vercel',
  vercelRole: 'vercel',
  vercelCreateProject: 'vercel',
  vercelProduction: 'vercel',
  vercelProtection: 'vercel',
  edgeoneSubAccount: 'edgeone',
} as const;

describe('credential guides', () => {
  it('use the same permission names as the save-time permission check', () => {
    for (const [key, name] of Object.entries(permissionNames)) {
      const provider = providers[key as keyof typeof providers];
      expect(provider, key).toBeDefined();
      const guide = guides[provider];
      const text = [
        ...guide.permissions.flatMap((permission) => [
          localized(permission.name),
          localized(permission.why),
        ]),
        guide.access ? localized(guide.access) : '',
      ].join('\n');
      expect(text, key).toContain(name);
    }
  });

  it('list each checked permission as its own row where the check names it as a row', () => {
    const rows = (provider: keyof typeof guides) =>
      guides[provider].permissions.map((permission) => localized(permission.name));
    expect(rows('cloudflare')).toEqual(
      expect.arrayContaining([
        permissionNames.cloudflareScripts,
        permissionNames.cloudflareZones,
        permissionNames.cloudflareRoutes,
      ]),
    );
    expect(rows('netlify')).toContain(permissionNames.netlifyOwner);
    expect(rows('vercel')).toEqual([permissionNames.vercelScope, permissionNames.vercelRole]);
    expect(rows('edgeone')).toContain(permissionNames.edgeoneSubAccount);
    expect(rows('edgeone-china')).toContain(permissionNames.edgeoneSubAccount);
  });
});

describe('Tencent Cloud key guides', () => {
  it('name exactly the actions the copied policy grants and say only the global site is untested', () => {
    for (const guide of Object.values(certificateKeyGuides)) {
      const names = guide.permissions.map((permission) => localized(permission.name)).join('\n');
      for (const action of certificateActions) expect(names).toContain(action);
      expect(localized(guide.caveat ?? '')).toContain('域名管理');
    }
    expect(localized(certificateKeyGuides.edgeone.caveat ?? '')).toContain('还没实测');
    expect(localized(certificateKeyGuides['edgeone-china'].caveat ?? '')).not.toContain('还没实测');
  });
});
