import { t as i18nT } from '../../../core/protocol/i18n';
import { useState, useSyncExternalStore, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { errorMessage } from '../../../core/protocol/contract';
import { t } from '../../../core/protocol/i18n';
import { Button } from '../../../ui/Button';
import { Input } from '../../../ui/Input';
import { Popover, PopoverContent, PopoverTrigger } from '../../../ui/Popover';
import { SettingRow } from '../../../ui/SettingRow';
import { SettingsGroup } from '../../../ui/SettingsGroup';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/Select';
import { Slider } from '../../../ui/Slider';
import { showToast } from '../../../ui/Toast';
import { appearanceSchema, type AppearancePreferences } from '../contract';
import { settingsClient } from './client';
import { WallpaperPicker } from './WallpaperPicker';

function observeTheme(listener: () => void) {
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme', 'data-palette', 'style'],
  });
  return () => observer.disconnect();
}

function colors() {
  const style = getComputedStyle(document.documentElement);
  return [
    document.documentElement.dataset.theme,
    style.getPropertyValue('--ink'),
    style.getPropertyValue('--page'),
  ].join('|');
}

const labels = {
  palette: { default: 'settings.default', sand: 'settings.warm_sand', slate: 'settings.blue_gray' },
  accent: {
    default: 'settings.default_blue',
    green: 'settings.pine_green',
    violet: 'settings.violet',
    orange: 'settings.amber_orange',
  },
  uiFont: {
    default: 'settings.follow_the_topic',
    system: 'settings.system_font',
    serif: 'settings.serif',
    yahei: 'settings.microsoft_yahei',
  },
  codeFont: {
    default: 'settings.follow_the_topic',
    consolas: 'Consolas',
    cascadia: 'Cascadia Code',
    menlo: 'Menlo',
  },
};
const contrasts = appearanceSchema.shape.contrast.unwrap().options;
const contrastLabels = ['settings.soft', 'settings.default', 'settings.enhance'];

export function FontSizePicker({
  label,
  value,
  min,
  max,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (size: number) => void;
}) {
  return (
    <Select value={String(value)} onValueChange={(next) => onChange(Number(next))}>
      <SelectTrigger className="w-24 tabular-nums" aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {Array.from({ length: max - min + 1 }, (_, i) => (
          <SelectItem key={i} value={String(min + i)}>
            {min + i} px
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function ColorField({
  title,
  value,
  onChange,
}: {
  title: string;
  value: string;
  onChange: (color: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const color = draft ?? value;
  const parsed = appearanceSchema.shape.lightInk.safeParse(color);
  const preview = parsed.success ? color : value;
  return (
    <div className="flex h-control-sm items-center gap-2 rounded-control bg-field px-2.5 hover:bg-hover-strong focus-within:shadow-focus touch:h-control-lg">
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          setDraft(null);
        }}
      >
        <PopoverTrigger asChild>
          <button
            aria-label={title}
            type="button"
            className="grid size-7 shrink-0 place-items-center rounded-full focus-visible:shadow-focus"
          >
            <span
              className="size-5 rounded-full shadow-hairline"
              style={{ backgroundColor: preview }}
            />
          </button>
        </PopoverTrigger>
        <PopoverContent
          aria-label={t('settings.adjust', { title })}
          align="end"
          className="grid w-64 gap-2 p-4"
        >
          <div className="mb-1 flex items-center gap-2 text-ui-body">
            <span
              className="size-5 rounded-full shadow-hairline"
              style={{ backgroundColor: preview }}
            />
            {title}
            <span className="ml-auto tabular-nums uppercase text-ink-2">{preview}</span>
          </div>
          {[i18nT('settings.red'), i18nT('settings.green'), i18nT('settings.blue')].map(
            (channel, index) => {
              const start = 1 + index * 2;
              const amount = parseInt(preview.slice(start, start + 2), 16);
              const label = t(channel);
              return (
                <div key={channel} className="flex items-center gap-3 text-ui-callout text-ink-2">
                  <span>{label}</span>
                  <Slider
                    variant="thin"
                    ariaLabel={label}
                    value={amount}
                    min={0}
                    max={255}
                    step={1}
                    onValueChange={(next) =>
                      setDraft(
                        preview.slice(0, start) +
                          next.toString(16).padStart(2, '0') +
                          preview.slice(start + 2),
                      )
                    }
                  />
                  <span className="w-8 shrink-0 text-right tabular-nums">{amount}</span>
                </div>
              );
            },
          )}
          <div className="mt-1 flex justify-end gap-2">
            <Button
              variant="ghost"
              onClick={() => {
                setDraft(null);
                setOpen(false);
              }}
            >
              {t('settings.cancel')}
            </Button>
            <Button
              variant="accent"
              disabled={preview === value}
              onClick={() => {
                onChange(preview);
                setDraft(null);
                setOpen(false);
              }}
            >
              {t('settings.application')}
            </Button>
          </div>
        </PopoverContent>
      </Popover>
      <Input
        aria-label={t('settings.color_value', { title })}
        variant="ghost"
        className="w-20 px-0 tabular-nums uppercase"
        readOnly={open}
        spellCheck={false}
        maxLength={7}
        value={color}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') setDraft(null);
          if (event.key === 'Enter') event.currentTarget.blur();
        }}
        onBlur={() => {
          if (open) return;
          setDraft(null);
          if (!parsed.success)
            showToast({ variant: 'error', title: t('settings.please_enter_a_six') });
          else if (color !== value) onChange(color);
        }}
      />
    </div>
  );
}

export function AppearanceOptions({
  themePicker,
  fontControl,
  children,
}: {
  themePicker: ReactNode;
  fontControl: ReactNode;
  children: ReactNode;
}) {
  const client = useQueryClient();
  const queryKey = ['settings', 'appearance'];
  const { data, error } = useQuery({
    queryKey,
    queryFn: () => settingsClient.appearance(),
    staleTime: Infinity,
  });
  const [mode, ink, page] = useSyncExternalStore(observeTheme, colors).split('|');
  const [width, setWidth] = useState<number | null>(null);
  const { mutate: save } = useMutation({
    mutationFn: (next: AppearancePreferences) => settingsClient.setAppearance(next),
    onSuccess: (next) => client.setQueryData(queryKey, next),
    onError: (cause: unknown) =>
      showToast({
        variant: 'error',
        title: t('settings.save_failed'),
        description: errorMessage(cause),
      }),
  });
  if (!data)
    return <p role="status">{error ? errorMessage(error) : t('settings.reading_settings')}</p>;
  const dark = mode === 'dark';
  const select = (key: keyof typeof labels, title: string) => (
    <Select value={data[key]} onValueChange={(next) => save({ ...data, [key]: next })}>
      <SelectTrigger aria-label={title} className="w-40">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {Object.entries(labels[key]).map(([value, label]) => (
          <SelectItem key={value} value={value}>
            <span className="flex items-center gap-2">
              {key === 'accent' && (
                <span
                  className={`${value === 'default' ? (dark ? 'dark' : 'theme-light') : `accent-${value}`} size-4 rounded-full bg-accent-fill`}
                />
              )}
              {key === 'palette' && (
                <span
                  className={`${value === 'default' ? (dark ? 'dark' : 'theme-light') : `palette-${value}`} grid h-5 w-12 gap-1 rounded-chip bg-surface p-1 shadow-hairline`}
                >
                  <span className="rounded-full bg-inset" />
                  <span className="w-1/2 rounded-full bg-ink" />
                </span>
              )}
              {t(label)}
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );

  const color = (
    key: 'darkInk' | 'darkPage' | 'lightInk' | 'lightPage',
    title: string,
    token: string,
    description: string,
  ) => {
    const choices = token.match(/#[0-9a-f]{6}/gi);
    const value = data[key] ?? choices?.[dark ? 1 : 0] ?? choices?.[0];
    return (
      <SettingRow
        settingId={key === 'lightInk' || key === 'darkInk' ? 'foreground' : 'background'}
        title={title}
        description={description}
      >
        <div className="flex items-center gap-3">
          <Button
            variant="ghost"
            disabled={!data[key]}
            onClick={() => save({ ...data, [key]: null })}
          >
            {t('settings.reset')}
          </Button>
          {value && (
            <ColorField
              title={title}
              value={value}
              onChange={(next) => save({ ...data, [key]: next })}
            />
          )}
        </div>
      </SettingRow>
    );
  };
  const { minValue, maxValue } = appearanceSchema.shape.codeSize.unwrap();
  const chatWidth = width ?? data.chatWidth;
  const contrast = contrasts.indexOf(data.contrast);
  return (
    <>
      <SettingsGroup title={t('settings.topic')}>
        <SettingRow
          settingId="theme"
          title={t('settings.light_and_dark_mode')}
          description={t('settings.light_dark_or_follow')}
        >
          {themePicker}
        </SettingRow>
        <SettingRow
          settingId="palette"
          title={t('settings.theme_color_matching')}
          description={t('settings.adjust_the_interface_code')}
        >
          {select('palette', t('settings.theme_color_matching'))}
        </SettingRow>
      </SettingsGroup>
      <WallpaperPicker />
      <SettingsGroup title={t('settings.page_preferences')}>
        <SettingRow
          settingId="ui-font"
          title={t('settings.interface_font')}
          description={t('settings.applies_to_interface_text')}
        >
          <div className="flex flex-wrap justify-end gap-2" data-setting-id="font-size">
            {select('uiFont', t('settings.interface_font'))}
            {fontControl}
          </div>
        </SettingRow>
        <SettingRow
          settingId="code-font"
          title={t('settings.code_font')}
          description={t('settings.used_for_code_file')}
        >
          <div className="flex flex-wrap justify-end gap-2">
            {select('codeFont', t('settings.code_font'))}
            <FontSizePicker
              label={t('settings.code_font_size')}
              value={data.codeSize}
              min={minValue!}
              max={maxValue!}
              onChange={(codeSize) => save({ ...data, codeSize })}
            />
          </div>
        </SettingRow>
        <SettingRow
          settingId="chat-width"
          title={t('settings.conversation_width')}
          description={t('settings.adjust_the_column_width')}
        >
          <div className="grid w-52 max-w-full">
            <Slider
              variant="thin"
              ariaLabel={t('settings.conversation_width')}
              min={0}
              max={100}
              step={5}
              value={chatWidth}
              onValueChange={setWidth}
              onValueCommit={(next) =>
                save({ ...data, chatWidth: next }, { onSettled: () => setWidth(null) })
              }
            />
            <div className="flex justify-between text-ui-callout tabular-nums text-ink-2">
              <span>{t('settings.standard')}</span>
              <span>{chatWidth}%</span>
              <span>{t('settings.tile')}</span>
            </div>
          </div>
        </SettingRow>
        <SettingRow
          settingId="accent"
          title={t('settings.accent_color')}
          description={t('settings.used_for_buttons_links')}
        >
          {select('accent', t('settings.accent_color'))}
        </SettingRow>
        {color(
          dark ? 'darkInk' : 'lightInk',
          t('settings.foreground_color'),
          ink!,
          t('settings.main_text_and_main'),
        )}
        {color(
          dark ? 'darkPage' : 'lightPage',
          t('settings.background_color'),
          page!,
          t('settings.page_and_window_backgrounds'),
        )}
        <SettingRow
          settingId="contrast"
          title={t('settings.page_contrast')}
          description={t('settings.adjust_the_visual_strength')}
        >
          <div className="flex w-52 max-w-full items-center gap-4">
            <Slider
              variant="thin"
              ariaLabel={t('settings.page_contrast')}
              labels={contrastLabels.map((label) => t(label))}
              min={0}
              max={contrasts.length - 1}
              step={1}
              value={contrast}
              onValueChange={(index) => save({ ...data, contrast: contrasts[index]! })}
            />
            <span className="shrink-0 text-ui-callout">{t(contrastLabels[contrast] ?? '')}</span>
          </div>
        </SettingRow>
        {children}
      </SettingsGroup>
    </>
  );
}
