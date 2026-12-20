import { t as i18nT } from '../../../core/protocol/i18n';
import { app, dialog, nativeImage, nativeTheme, type WebContents } from 'electron';
import { readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { hostPorts } from '../../../core/ports';
import { t } from '../../../core/protocol/i18n';
import {
  wallpaperFrame,
  type Wallpaper,
  type ThemePreference,
  type ZoomPreference,
} from '../contract';
import { readSetting, savedOpenAtLogin, writeSetting } from './prefs';

const wallpaperPath = () => join(app.getPath('userData'), 'chat-wallpaper.jpg');

export async function wallpaper() {
  const bytes = await readFile(wallpaperPath()).catch(() => null);
  if (!bytes) return null;
  const src = 'data:image/jpeg;base64,' + bytes.toString('base64');
  const frame = wallpaperFrame.parse(JSON.parse(readSetting('wallpaper-frame') ?? '{}'));
  return { src, ...nativeImage.createFromBuffer(bytes).getSize(), ...frame };
}

export async function setWallpaper(next: Wallpaper | null) {
  if (!next) {
    await rm(wallpaperPath(), { force: true });
    writeSetting('wallpaper-frame', '{}');
    return;
  }
  const { src, x, y, zoom } = next;
  await writeFile(wallpaperPath(), Buffer.from(src.slice(src.indexOf(',') + 1), 'base64'));
  writeSetting('wallpaper-frame', JSON.stringify({ x, y, zoom }));
}

export async function chooseWallpaper() {
  const { filePaths } = await dialog.showOpenDialog({
    properties: ['openFile'],
    filters: [{ name: t('settings.pictures'), extensions: ['jpg', 'jpeg', 'png'] }],
  });
  const path = filePaths[0];
  if (!path) return null;
  const image = nativeImage.createFromPath(path);
  if (image.isEmpty()) throw new Error(t('settings.unable_to_read_image'));
  const { width, height } = image.getSize();
  const resized =
    Math.max(width, height) > 2560
      ? image.resize(width > height ? { width: 2560 } : { height: 2560 })
      : image;
  const jpeg = resized.toJPEG(90);
  return {
    src: 'data:image/jpeg;base64,' + jpeg.toString('base64'),
    width,
    height,
    ...wallpaperFrame.parse({}),
  };
}

export function applyTheme(theme: ThemePreference): ThemePreference {
  nativeTheme.themeSource = theme;
  return theme;
}

export function setTheme(theme: ThemePreference): ThemePreference {
  writeSetting('theme', theme);
  return applyTheme(theme);
}

export function setZoom(zoom: ZoomPreference): ZoomPreference {
  writeSetting('zoom', String(zoom));
  (hostPorts().workspaceClient() as WebContents | null)?.setZoomFactor(zoom);
  return zoom;
}

export function openAtLogin(): boolean {
  if (!app.isPackaged) return savedOpenAtLogin();
  return process.platform === 'win32'
    ? app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin
    : app.getLoginItemSettings().openAtLogin;
}

export function setOpenAtLogin(enabled: boolean): boolean {
  if (app.isPackaged && process.platform === 'darwin') {
    app.setLoginItemSettings({ openAtLogin: enabled });
    const actual = app.getLoginItemSettings();
    if (enabled && actual.status === 'requires-approval')
      throw new Error(t('settings.please_allow_nisyro_in'));
    if (actual.openAtLogin !== enabled || (!enabled && actual.status === 'requires-approval'))
      throw new Error(
        t(
          enabled ? i18nT('settings.macos_fails_to_enable') : i18nT('settings.macos_fails_to_turn'),
        ),
      );
    writeSetting('open-at-login', enabled ? '1' : '0');
    return enabled;
  }
  writeSetting('open-at-login', enabled ? '1' : '0');
  if (app.isPackaged)
    app.setLoginItemSettings({
      openAtLogin: enabled,
      ...(process.platform === 'win32' ? { args: ['--hidden'] } : {}),
    });
  return enabled;
}
