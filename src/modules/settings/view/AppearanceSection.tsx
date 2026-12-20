import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckIcon as Check } from '@heroicons/react/24/outline';
import {
  fontSizeMax,
  fontSizeMin,
  zoomLevels,
  type IconPreference,
  type ThemePreference,
  type ZoomPreference,
} from '../contract';
import { cn } from '../../../ui/cn';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/Select';
import blackLogo from '../../../../assets/Nisyro_black_bg.svg';
import whiteLogo from '../../../../assets/Nisyro_white_bg.svg';
import { SectionHeader } from '../../../ui/SectionHeader';
import { SettingRow } from '../../../ui/SettingRow';
import { SettingsGroup } from '../../../ui/SettingsGroup';
import { settingsClient } from './client';
import { AppearanceOptions, FontSizePicker } from './AppearanceOptions';
import { showToast } from '../../../ui/Toast';
import { errorMessage } from '../../../core/protocol/contract';
import { t } from '../../../core/protocol/i18n';

const themes: Array<{ id: ThemePreference; label: string }> = [
  { id: 'light', label: 'settings.light_mode' },
  { id: 'dark', label: 'settings.dark_mode' },
  { id: 'system', label: 'settings.follow_the_system' },
];

const icons: Array<{ id: IconPreference; label: string; src: string }> = [
  { id: 'white', label: 'settings.white_background', src: whiteLogo },
  { id: 'black', label: 'settings.black_bottom', src: blackLogo },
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
  const queryClient = useQueryClient();
  const icon =
    useQuery({
      queryKey: ['settings', 'icon'],
      queryFn: () => settingsClient.icon(),
      enabled: Boolean(window.nisyro),
    }).data ?? 'white';
  const themeSave = useOptionSave();
  const iconSave = useOptionSave();
  const zoomSave = useOptionSave();
  const fontSave = useOptionSave();

  const selectTheme = (next: ThemePreference) => {
    if (next === theme || themeSave.busy) return;
    void themeSave.save(() => onThemeChange(next));
  };

  const selectIcon = (next: IconPreference) => {
    if (next === icon || iconSave.busy) return;
    void iconSave.save(async () => {
      queryClient.setQueryData(
        ['settings', 'icon'],
        window.nisyro ? await settingsClient.setIcon(next) : next,
      );
    });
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
    <>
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

      <SettingRow
        description={t('settings.it_will_take_effect')}
        settingId="icon"
        title={t('settings.application_icon')}
      >
        <div
          aria-label={t('settings.application_icon')}
          className="flex flex-wrap items-center gap-2"
          role="group"
        >
          {icons.map(({ id, label, src }) => (
            <button
              aria-label={t(label)}
              aria-pressed={icon === id}
              className={cn(
                'relative rounded-card border border-line p-2 transition-colors',
                icon === id ? 'border-ink bg-hover' : 'border-line hover:bg-hover',
              )}
              disabled={iconSave.busy}
              key={id}
              onClick={() => selectIcon(id)}
              title={t(label)}
              type="button"
            >
              <img alt="" className="size-12 rounded-control border border-line" src={src} />
              {icon === id ? (
                <span className="absolute -right-1.5 -top-1.5 grid size-4 place-items-center rounded-full bg-ink text-surface">
                  <Check className="size-2.5" />
                </span>
              ) : null}
            </button>
          ))}
        </div>
      </SettingRow>
    </>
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
