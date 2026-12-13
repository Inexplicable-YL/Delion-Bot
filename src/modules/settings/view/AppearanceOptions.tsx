import { useSyncExternalStore, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PhotoIcon } from '@heroicons/react/24/outline';
import { errorMessage } from '../../../core/protocol/contract';
import { Button } from '../../../ui/Button';
import { SettingRow } from '../../../ui/SettingRow';
import { SettingsGroup } from '../../../ui/SettingsGroup';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/Select';
import { StepperControl } from '../../../ui/Stepper';
import { showToast } from '../../../ui/Toast';
import { appearanceSchema, type AppearancePreferences } from '../contract';
import { settingsClient } from './client';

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
  contrast: { soft: '柔和', default: '默认', strong: '增强' },
};

export function AppearanceOptions({
  themePicker,
  fontControl,
}: {
  themePicker: ReactNode;
  fontControl: ReactNode;
}) {
  const client = useQueryClient();
  const queryKey = ['settings', 'appearance'];
  const wallpaperKey = ['settings', 'wallpaper'];
  const { data, error } = useQuery({
    queryKey,
    queryFn: () => settingsClient.appearance(),
    staleTime: Infinity,
  });
  const wallpaper = useQuery({
    queryKey: wallpaperKey,
    queryFn: () => settingsClient.wallpaper(),
    staleTime: Infinity,
  });
  const [mode, ink, page] = useSyncExternalStore(observeTheme, colors).split('|');
  const onError = (cause: unknown) =>
    showToast({ variant: 'error', title: '保存失败', description: errorMessage(cause) });
  const { mutate: save } = useMutation({
    mutationFn: (next: AppearancePreferences) => settingsClient.setAppearance(next),
    onSuccess: (next) => client.setQueryData(queryKey, next),
    onError,
  });
  const image = useMutation({
    mutationFn: (action: 'choose' | 'clear') => settingsClient.setWallpaper(action),
    onSuccess: (next) => client.setQueryData(wallpaperKey, next),
    onError,
  });
  if (!data) return <p role="status">{error ? errorMessage(error) : '正在读取设置…'}</p>;
  const select = (key: keyof typeof labels, title: string) => (
    <Select value={data[key]} onValueChange={(next) => save({ ...data, [key]: next })}>
      <SelectTrigger aria-label={title}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {Object.entries(labels[key]).map(([value, label]) => (
          <SelectItem key={value} value={value}>
            {label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
  const dark = mode === 'dark';
  const color = (
    key: 'darkInk' | 'darkPage' | 'lightInk' | 'lightPage',
    title: string,
    token: string,
  ) => {
    const choices = token.match(/#[0-9a-f]{6}/gi);
    const value = data[key] ?? choices?.[dark ? 1 : 0] ?? choices?.[0];
    return (
      <SettingRow
        settingId={key}
        title={title}
        description={dark ? '仅用于深色模式。' : '仅用于浅色模式。'}
      >
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            disabled={!data[key]}
            onClick={() => save({ ...data, [key]: null })}
          >
            重置
          </Button>
          <label className="flex h-control-sm items-center gap-2 rounded-control bg-field px-2 text-ui-callout tabular-nums">
            <input
              aria-label={title}
              type="color"
              className="size-6 cursor-pointer"
              value={value}
              onChange={(event) => save({ ...data, [key]: event.target.value })}
            />
            {value?.toUpperCase()}
          </label>
        </div>
      </SettingRow>
    );
  };
  const { minValue, maxValue } = appearanceSchema.shape.codeSize.unwrap();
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
      <SettingsGroup title="壁纸">
        <SettingRow
          settingId="wallpaper"
          title="对话背景"
          description="选择本地 PNG 或 JPEG 图片，自动适应对话区域。"
          leading={
            wallpaper.data ? (
              <img
                className="h-14 w-20 shrink-0 rounded-control object-cover"
                alt="壁纸预览"
                src={wallpaper.data}
              />
            ) : (
              <div className="grid h-14 w-20 shrink-0 place-items-center rounded-control bg-field">
                <PhotoIcon className="size-5 text-ink-2" />
              </div>
            )
          }
        >
          <div className="flex items-center gap-2">
            {wallpaper.data && (
              <Button
                variant="ghost"
                disabled={image.isPending}
                onClick={() => image.mutate('clear')}
              >
                移除
              </Button>
            )}
            <Button
              variant="secondary"
              disabled={image.isPending}
              onClick={() => image.mutate('choose')}
            >
              {wallpaper.data ? '更换壁纸' : '添加壁纸'}
            </Button>
          </div>
        </SettingRow>
      </SettingsGroup>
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
          description="用于代码、文件预览、差异视图和终端。未安装时使用系统等宽字体。"
        >
          <div className="flex flex-wrap justify-end gap-2">
            {select('codeFont', '代码字体')}
            <StepperControl
              label="代码字号"
              display={String(data.codeSize)}
              canDecrease={data.codeSize > minValue!}
              canIncrease={data.codeSize < maxValue!}
              onStep={(delta) => save({ ...data, codeSize: data.codeSize + delta })}
            />
          </div>
        </SettingRow>
        <SettingRow
          settingId="chat-width"
          title="对话宽度"
          description="调整聊天内容和输入框的列宽。"
        >
          <div className="grid w-44 gap-1">
            <input
              aria-label="对话宽度"
              className="w-full accent-accent-fill"
              type="range"
              min={0}
              max={100}
              step={5}
              value={data.chatWidth}
              onChange={(event) => save({ ...data, chatWidth: event.target.valueAsNumber })}
            />
            <div className="flex justify-between text-ui-subhead text-ink-2">
              <span>标准</span>
              <span>{data.chatWidth}%</span>
              <span>平铺</span>
            </div>
          </div>
        </SettingRow>
        <SettingRow settingId="accent" title="强调色" description="用于按钮、链接和选中状态。">
          {select('accent', '强调色')}
        </SettingRow>
        {color(dark ? 'darkInk' : 'lightInk', '前景色', ink!)}
        {color(dark ? 'darkPage' : 'lightPage', '背景色', page!)}
        <SettingRow
          settingId="contrast"
          title="页面对比度"
          description="调整描边、悬停和控件的视觉强度。"
        >
          {select('contrast', '页面对比度')}
        </SettingRow>
      </SettingsGroup>
    </>
  );
}
