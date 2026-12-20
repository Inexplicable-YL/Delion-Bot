import { useSyncExternalStore } from 'react';
import { getLocale, setLocale, subscribeLocale, t } from '../../../core/protocol/i18n';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/Select';
import { SettingRow } from '../../../ui/SettingRow';
import { showToast } from '../../../ui/Toast';
import { errorMessage } from '../../../core/protocol/contract';
import type { LocalePreference } from '../contract';
import { settingsClient } from './client';

const locales: Array<{ value: LocalePreference; label: string }> = [
  { value: 'zh-CN', label: 'settings.simplified_chinese' },
  { value: 'en-US', label: 'English' },
];

export function LocaleSetting() {
  const locale = useSyncExternalStore(subscribeLocale, getLocale, getLocale);
  const change = async (next: LocalePreference) => {
    try {
      const saved = window.nisyro ? await settingsClient.setLocale(next) : next;
      setLocale(saved);
    } catch (cause) {
      showToast({
        variant: 'error',
        title: t('settings.save_failed'),
        description: errorMessage(cause),
      });
    }
  };
  return (
    <SettingRow
      settingId="locale"
      title={t('settings.interface_language')}
      description={t('settings.select_the_language_displayed')}
    >
      <Select value={locale} onValueChange={(next) => void change(next as LocalePreference)}>
        <SelectTrigger aria-label={t('settings.interface_language')} className="w-32">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {locales.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {t(item.label)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </SettingRow>
  );
}
