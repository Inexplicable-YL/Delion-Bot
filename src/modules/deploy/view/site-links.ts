import { intlDateTimeFormat, t as i18nT } from '../../../core/protocol/i18n';
import { errorMessage } from '../../../core/protocol/contract';
import { showToast } from '../../../ui/Toast';
import { type DeployedSite, type SiteAccess } from '../contract';
import { deployClient } from './client';

const timeOptions: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit' };
const dayOptions: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
};
const dateOptions: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
};
export const dateFormat = {
  format(value: Date | number) {
    return intlDateTimeFormat(dateOptions).format(value);
  },
};

function domainUrl(domain: string) {
  return /^https?:\/\//.test(domain) ? domain : `https://${domain}`;
}

export const isPreview = (site: DeployedSite) => site.lastState.access?.kind === 'preview';

export const previewOnly = (site: DeployedSite) => isPreview(site) && !site.customDomain;

export const siteAddress = (site: DeployedSite) =>
  site.customDomain ? domainUrl(site.customDomain) : site.url;

const accessLabels: Record<SiteAccess['kind'], string> = {
  public: 'deploy.anyone_can_open',
  restricted: 'deploy.cannot_be_opened_by',
  preview: 'deploy.only_preview_links_can',
  regional: 'deploy.mainland_china_cannot_be',
  unchecked: 'deploy.unconfirmed_whether_it_can',
};

export function shownAccess(site: DeployedSite) {
  const access = site.lastState.access;
  if (!access) return null;
  if (access.kind === 'preview' && site.customDomain)
    return {
      label: i18nT('deploy.custom_domain_names_can'),
      note: i18nT('deploy.visitors_open_with_custom', { value0: site.customDomain }),
    };
  return { label: accessLabels[access.kind], note: access.note };
}

export function updatedLabel(iso: string, now: number) {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (minutes < 1) return i18nT('deploy.just_now');
  if (minutes < 60) return i18nT('deploy.minutes_ago', { value0: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return i18nT('deploy.hours_ago', { value0: hours });
  const days = Math.floor(hours / 24);
  if (days < 30) return i18nT('deploy.days_ago', { value0: days });
  return intlDateTimeFormat(dayOptions).format(new Date(iso));
}

function expiry(expiresAt: string | null) {
  return expiresAt
    ? i18nT('deploy.valid_for_about_3', {
        value0: intlDateTimeFormat(timeOptions).format(new Date(expiresAt)),
      })
    : '';
}

export async function copyLink(site: DeployedSite) {
  try {
    const link = await deployClient.copyLink(site.id);
    showToast(
      link.expiresAt
        ? {
            variant: 'success',
            title: i18nT('deploy.preview_link_copied'),
            description: expiry(link.expiresAt),
          }
        : {
            variant: 'success',
            title: i18nT('deploy.link_copied'),
            description: link.url,
          },
    );
  } catch (error) {
    showToast({
      variant: 'error',
      title: i18nT('deploy.copy_failed'),
      description: previewOnly(site)
        ? errorMessage(error)
        : i18nT('deploy.please_copy_manually', { value0: siteAddress(site) }),
    });
  }
}

export async function openPreview(site: DeployedSite) {
  try {
    const link = await deployClient.openPreview(site.id);
    showToast({
      variant: 'success',
      title: i18nT('deploy.preview_link_opened'),
      description: expiry(link.expiresAt),
    });
  } catch (error) {
    showToast({
      variant: 'error',
      title: i18nT('deploy.unable_to_open_preview'),
      description: errorMessage(error),
    });
  }
}
