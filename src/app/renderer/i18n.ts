import { useSyncExternalStore } from 'react';
import { getLocale, setLocale, subscribeLocale, type Locale } from '../../core/protocol/i18n';
import { settingsClient } from '../../modules/settings/view';

export async function initializeLocale(): Promise<void> {
  const fallback = localStorage.getItem('nisyro.locale') === 'en-US' ? 'en-US' : 'zh-CN';
  const locale = window.nisyro ? await settingsClient.locale().catch(() => fallback) : fallback;
  setLocale(locale);
}

export function useAppLocale(): Locale {
  return useSyncExternalStore(subscribeLocale, getLocale, getLocale);
}
