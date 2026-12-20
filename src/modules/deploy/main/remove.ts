import { t as i18nT } from '../../../core/protocol/i18n';
import { providerNames, type DeployedSite } from '../contract';
import { adapterFor } from './adapters';
import { credentialFor } from './credentials';
import { failureOutcome } from './errors';
import { forgetSite, getSite } from './registry';
import { forgetThumbnails } from './thumbnail-files';

export async function removeSite(
  id: string,
  options: { localOnly?: boolean; signal?: AbortSignal } = {},
) {
  const site: DeployedSite = getSite(id);
  if (options.localOnly) {
    forgetSite(site.id);
    await forgetThumbnails(site.id);
    return {
      ok: true as const,
      id: site.id,
      remote: 'kept' as const,
      message: i18nT('deploy.local_registration_removed_item', {
        value0: i18nT(providerNames[site.provider]),
      }),
    };
  }
  const signal = options.signal ?? AbortSignal.timeout(120_000);
  try {
    const remote = await adapterFor(site.provider).remove(
      credentialFor(site.provider) as never,
      site.projectRef,
      signal,
    );
    forgetSite(site.id);
    await forgetThumbnails(site.id);
    return {
      ok: true as const,
      id: site.id,
      remote,
      message:
        remote === 'missing'
          ? i18nT('deploy.this_item_no_longer', { value0: i18nT(providerNames[site.provider]) })
          : i18nT('deploy.has_been_removed_from', {
              value0: i18nT(providerNames[site.provider]),
              value1: site.name,
              value2: site.customDomain
                ? i18nT('deploy.if_you_have_manually', { value0: site.customDomain })
                : '',
            }),
    };
  } catch (error) {
    return failureOutcome(error, site.provider, 'remove');
  }
}
