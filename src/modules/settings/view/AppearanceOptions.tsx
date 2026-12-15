import { useState, useSyncExternalStore, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { errorMessage } from '../../../core/protocol/contract';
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
  palette: { default: '默认', sand: '暖沙', slate: '青灰' },
  accent: { default: '默认蓝', green: '松绿', violet: '紫罗兰', orange: '琥珀橙' },
  uiFont: { default: '跟随主题', system: '系统字体', serif: '衬线体', yahei: '微软雅黑' },
  codeFont: {
    default: '跟随主题',
    consolas: 'Consolas',
    cascadia: 'Cascadia Code',
    menlo: 'Menlo',
  },
};
const contrasts = appearanceSchema.shape.contrast.unwrap().options;
const contrastLabels = ['柔和', '默认', '增强'];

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
        <PopoverContent aria-label={`调整${title}`} align="end" className="grid w-64 gap-2 p-4">
          <div className="mb-1 flex items-center gap-2 text-ui-body">
            <span
              className="size-5 rounded-full shadow-hairline"
              style={{ backgroundColor: preview }}
            />
            {title}
            <span className="ml-auto tabular-nums uppercase text-ink-2">{preview}</span>
          </div>
          {['红', '绿', '蓝'].map((channel, index) => {
            const start = 1 + index * 2;
            const amount = parseInt(preview.slice(start, start + 2), 16);
            return (
              <div key={channel} className="flex items-center gap-3 text-ui-callout text-ink-2">
                <span>{channel}</span>
                <Slider
                  variant="thin"
                  ariaLabel={channel}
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
          })}
          <div className="mt-1 flex justify-end gap-2">
            <Button
              variant="ghost"
              onClick={() => {
                setDraft(null);
                setOpen(false);
              }}
            >
              取消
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
              应用
            </Button>
          </div>
        </PopoverContent>
      </Popover>
      <Input
        aria-label={`${title}色值`}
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
            showToast({ variant: 'error', title: '请输入以 # 开头的六位十六进制颜色' });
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
      showToast({ variant: 'error', title: '保存失败', description: errorMessage(cause) }),
  });
  if (!data) return <p role="status">{error ? errorMessage(error) : '正在读取设置…'}</p>;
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
              {label}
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
            重置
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
      <SettingsGroup title="主题">
        <SettingRow
          settingId="theme"
          title="明暗模式"
          description="浅色、深色或跟随系统，适用于所有主题。"
        >
          {themePicker}
        </SettingRow>
        <SettingRow
          settingId="palette"
          title="主题配色"
          description="调整界面、代码背景与文字配色。"
        >
          {select('palette', '主题配色')}
        </SettingRow>
      </SettingsGroup>
      <WallpaperPicker />
      <SettingsGroup title="页面偏好">
        <SettingRow settingId="ui-font" title="界面字体" description="应用于界面文字和对话正文。">
          <div className="flex flex-wrap justify-end gap-2" data-setting-id="font-size">
            {select('uiFont', '界面字体')}
            {fontControl}
          </div>
        </SettingRow>
        <SettingRow
          settingId="code-font"
          title="代码字体"
          description="用于代码、文件预览、差异视图和终端。"
        >
          <div className="flex flex-wrap justify-end gap-2">
            {select('codeFont', '代码字体')}
            <FontSizePicker
              label="代码字号"
              value={data.codeSize}
              min={minValue!}
              max={maxValue!}
              onChange={(codeSize) => save({ ...data, codeSize })}
            />
          </div>
        </SettingRow>
        <SettingRow
          settingId="chat-width"
          title="对话宽度"
          description="调整聊天内容和输入框的列宽。"
        >
          <div className="grid w-52 max-w-full">
            <Slider
              variant="thin"
              ariaLabel="对话宽度"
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
              <span>标准</span>
              <span>{chatWidth}%</span>
              <span>平铺</span>
            </div>
          </div>
        </SettingRow>
        <SettingRow settingId="accent" title="强调色" description="用于按钮、链接和选中状态。">
          {select('accent', '强调色')}
        </SettingRow>
        {color(dark ? 'darkInk' : 'lightInk', '前景色', ink!, '正文和主要图标。')}
        {color(dark ? 'darkPage' : 'lightPage', '背景色', page!, '页面和窗口背景。')}
        <SettingRow
          settingId="contrast"
          title="页面对比度"
          description="调整描边、悬停和控件的视觉强度。"
        >
          <div className="flex w-52 max-w-full items-center gap-4">
            <Slider
              variant="thin"
              ariaLabel="页面对比度"
              labels={contrastLabels}
              min={0}
              max={contrasts.length - 1}
              step={1}
              value={contrast}
              onValueChange={(index) => save({ ...data, contrast: contrasts[index]! })}
            />
            <span className="shrink-0 text-ui-callout">{contrastLabels[contrast]}</span>
          </div>
        </SettingRow>
        {children}
      </SettingsGroup>
    </>
  );
}
