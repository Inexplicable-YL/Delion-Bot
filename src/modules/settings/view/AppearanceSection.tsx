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
import blackLogo from '../../../../assets/DelionBot_black_bg.svg';
import whiteLogo from '../../../../assets/DelionBot_white_bg.svg';
import { SectionHeader } from '../../../ui/SectionHeader';
import { SettingRow } from '../../../ui/SettingRow';
import { SettingsGroup } from '../../../ui/SettingsGroup';
import { settingsClient } from './client';
import { AppearanceOptions, FontSizePicker } from './AppearanceOptions';
import { showToast } from '../../../ui/Toast';
import { errorMessage } from '../../../core/protocol/contract';

const themes: Array<{ id: ThemePreference; label: string }> = [
  { id: 'light', label: '浅色模式' },
  { id: 'dark', label: '深色模式' },
  { id: 'system', label: '跟随系统' },
];

const icons: Array<{ id: IconPreference; label: string; src: string }> = [
  { id: 'white', label: '白底', src: whiteLogo },
  { id: 'black', label: '黑底', src: blackLogo },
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
      showToast({ variant: 'error', title: '保存失败', description: errorMessage(cause) });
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
      enabled: Boolean(window.delionBot),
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
        window.delionBot ? await settingsClient.setIcon(next) : next,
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
    <div aria-label="主题" className="grid w-64 max-w-full grid-cols-3 gap-2 lg:w-80" role="group">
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
          {label}
        </button>
      ))}
    </div>
  );
  const fontControl = (
    <FontSizePicker
      label="字号"
      min={fontSizeMin}
      max={fontSizeMax}
      value={fontSize}
      onChange={selectFontSize}
    />
  );
  const display = (
    <>
      <SettingRow settingId="zoom" title="页面缩放">
        <Select
          value={String(zoom)}
          onValueChange={(next) => selectZoom(Number(next) as ZoomPreference)}
        >
          <SelectTrigger aria-label="页面缩放" className="w-24 tabular-nums">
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

      <SettingRow description="重启应用后生效。" settingId="icon" title="应用图标">
        <div aria-label="应用图标" className="flex flex-wrap items-center gap-2" role="group">
          {icons.map(({ id, label, src }) => (
            <button
              aria-label={label}
              aria-pressed={icon === id}
              className={cn(
                'relative rounded-card border border-line p-2 transition-colors',
                icon === id ? 'border-ink bg-hover' : 'border-line hover:bg-hover',
              )}
              disabled={iconSave.busy}
              key={id}
              onClick={() => selectIcon(id)}
              title={label}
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
      <SectionHeader title="外观" />
      {window.delionBot ? (
        <AppearanceOptions themePicker={themePicker} fontControl={fontControl}>
          {display}
        </AppearanceOptions>
      ) : (
        <>
          <SettingsGroup title="主题">{themePicker}</SettingsGroup>
          <SettingsGroup title="页面偏好">
            <SettingRow settingId="font-size" title="字号">
              {fontControl}
            </SettingRow>
            {display}
          </SettingsGroup>
        </>
      )}
    </div>
  );
}
