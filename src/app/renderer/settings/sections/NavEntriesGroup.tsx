import { SettingsDetails } from '../../../../modules/settings/view';
import { Switch } from '../../../../ui/Switch';
import { SettingRow } from '../../../../ui/SettingRow';
import { SettingsGroup } from '../../../../ui/SettingsGroup';
import { usePreferences } from '../../shell/preferences';
import { navEntries } from '../../navigation/entries';
import { t } from '../../../../core/protocol/i18n';

export function NavEntriesGroup() {
  const hiddenEntries = usePreferences((state) => state.hiddenNavEntries);
  const setEntryVisible = usePreferences((state) => state.setNavEntryVisible);

  return (
    <div className="grid gap-2">
      <SettingsGroup settingId="nav-entries" title={t('settings.preferences')}>
        <SettingsDetails title={t('settings.navigation_entries')}>
          {navEntries.map((entry) => (
            <SettingRow key={entry.id} settingId={`nav-entry-${entry.id}`} title={t(entry.label)}>
              <Switch
                checked={!hiddenEntries.includes(entry.id)}
                label={t('shell.show_in_navigation', { entry: t(entry.label) })}
                onChange={(next) => setEntryVisible(entry.id, next)}
              />
            </SettingRow>
          ))}
        </SettingsDetails>
      </SettingsGroup>
    </div>
  );
}
