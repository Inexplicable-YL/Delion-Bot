import type { SearchProvider } from '../../search';
import { t } from '../../../core/protocol/i18n';
import { settingsSectionLabels } from '../contract';
import { settingsMatches, settingsSectionSummaries } from '../search-index';

export const settingsSearch: SearchProvider = {
  id: 'setting',
  get label() {
    return t('settings.settings');
  },
  icon: 'settings',
  search(query, limit) {
    return [...settingsMatches(query).keys()].slice(0, limit).map((section) => ({
      id: section,
      title: t(settingsSectionLabels[section]),
      subtitle: t('settings.settings_2', { summary: t(settingsSectionSummaries[section]) }),
      target: { page: 'settings', section },
    }));
  },
};
