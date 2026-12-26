import { useState } from 'react';
import {
  fontSizeMax,
  fontSizeMin,
  zoomLevels,
  type ThemePreference,
  type ZoomPreference,
} from '../contract';
import { cn } from '../../../ui/cn';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/Select';
import { SectionHeader } from '../../../ui/SectionHeader';
import { SettingRow } from '../../../ui/SettingRow';
import { SettingsGroup } from '../../../ui/SettingsGroup';
import { AppearanceOptions, FontSizePicker } from './AppearanceOptions';
import { showToast } from '../../../ui/Toast';
import { errorMessage } from '../../../core/protocol/contract';
import { t } from '../../../core/protocol/i18n';

const themes: Array<{ id: ThemePreference; label: string }> = [
  { id: 'light', label: 'settings.light_mode' },
  { id: 'dark', label: 'settings.dark_mode' },
  { id: 'system', label: 'settings.follow_the_system' },
];

const zoomLabel = (zoom: ZoomPreference) => `${Math.round(zoom * 100)}%`;

function useOptionSave() {
  const [busy, setBusy] = useState(false);
  const save = async (operation: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await operation();
    } catch (cause) {
      showToast({
        variant: 'error',
        title: t('settings.save_failed'),
        description: errorMessage(cause),
      });
    }
    setBusy(false);
  };
  return { busy, save };
}

export function AppearanceSection({
  fontSize,
  onFontSizeChange,
  onThemeChange,
  onZoomChange,
  theme,
  zoom,
}: {
  fontSize: number;
  onFontSizeChange: (size: number) => Promise<void>;
  onThemeChange: (theme: ThemePreference) => Promise<void>;
  onZoomChange: (zoom: ZoomPreference) => Promise<void>;
  theme: ThemePreference;
  zoom: ZoomPreference;
}) {
  const themeSave = useOptionSave();
  const zoomSave = useOptionSave();
  const fontSave = useOptionSave();

  const selectTheme = (next: ThemePreference) => {
    if (next === theme || themeSave.busy) return;
    void themeSave.save(() => onThemeChange(next));
  };

  const selectZoom = (next: ZoomPreference) => {
    if (next === zoom || zoomSave.busy) return;
    void zoomSave.save(() => onZoomChange(next));
  };

  const selectFontSize = (next: number) => {
    if (next === fontSize || fontSave.busy) return;
    void fontSave.save(() => onFontSizeChange(next));
  };

  const themePicker = (
    <div
      aria-label={t('settings.topic')}
      className="grid w-64 max-w-full grid-cols-3 gap-2 lg:w-80"
      role="group"
    >
      {themes.map(({ id, label }) => (
        <button
          aria-pressed={theme === id}
          className="group grid min-w-0 content-start gap-2 rounded-control text-ui-callout text-ink-2 transition-colors hover:text-ink aria-pressed:text-ink"
          disabled={themeSave.busy}
          key={id}
          onClick={() => selectTheme(id)}
          type="button"
        >
          <span className="grid rounded-control border-2 border-line p-0.5 transition-colors group-hover:border-line-strong group-aria-pressed:border-accent-ink">
            <span
              className="relative flex h-12 overflow-hidden rounded-chip shadow-hairline lg:h-14"
              aria-hidden="true"
            >
              {(id === 'system' ? ['light', 'dark'] : [id]).map((mode) => (
                <span
                  key={mode}
                  className={cn(
                    'absolute inset-0 grid grid-rows-3 gap-1 bg-surface p-1.5',
                    mode === 'dark' ? 'dark' : 'theme-light',
                    id === 'system' && mode === 'dark' && '[clip-path:inset(0_0_0_50%)]',
                  )}
                >
                  <span className="rounded-chip bg-field" />
                  <span className="rounded-chip bg-field" />
                  <span className="aspect-square h-full justify-self-end rounded-chip bg-ink" />
                </span>
              ))}
            </span>
          </span>
          {t(label)}
        </button>
      ))}
    </div>
  );

  const fontControl = (
    <FontSizePicker
      label={t('settings.font_size')}
      min={fontSizeMin}
      max={fontSizeMax}
      value={fontSize}
      onChange={selectFontSize}
    />
  );

  const display = (
    <SettingRow settingId="zoom" title={t('settings.page_zoom')}>
      <Select
        value={String(zoom)}
        onValueChange={(next) => selectZoom(Number(next) as ZoomPreference)}
      >
        <SelectTrigger aria-label={t('settings.page_zoom')} className="w-24 tabular-nums">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {zoomLevels.map((level) => (
            <SelectItem key={level} value={String(level)}>
              {zoomLabel(level)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </SettingRow>
  );

  return (
    <div className="grid gap-8">
      <SectionHeader title={t('settings.appearance')} />
      {window.nisyro ? (
        <AppearanceOptions themePicker={themePicker} fontControl={fontControl}>
          {display}
        </AppearanceOptions>
      ) : (
        <>
          <SettingsGroup title={t('settings.topic')}>{themePicker}</SettingsGroup>
          <SettingsGroup title={t('settings.page_preferences')}>
            <SettingRow settingId="font-size" title={t('settings.font_size')}>
              {fontControl}
            </SettingRow>
            {display}
          </SettingsGroup>
        </>
      )}
    </div>
  );
}
