import { app, dialog, nativeImage, nativeTheme, type WebContents } from 'electron';
import { readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { hostPorts } from '../../../core/ports';
import type { ThemePreference, ZoomPreference } from '../contract';
import { savedOpenAtLogin, writeSetting } from './prefs';

const wallpaperPath = () => join(app.getPath('userData'), 'chat-wallpaper.jpg');

export async function wallpaper() {
  const bytes = await readFile(wallpaperPath(), 'base64').catch(() => null);
  return bytes && 'data:image/jpeg;base64,' + bytes;
}

export async function setWallpaper(action: 'choose' | 'clear') {
  if (action === 'clear') {
    await rm(wallpaperPath(), { force: true });
    return null;
  }
  const { filePaths } = await dialog.showOpenDialog({
    properties: ['openFile'],
    filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png'] }],
  });
  const path = filePaths[0];
  if (!path) return wallpaper();
  const image = nativeImage.createFromPath(path);
  if (image.isEmpty()) throw new Error('无法读取图片，请选择 PNG 或 JPEG 文件。');
  const { width, height } = image.getSize();
  const resized =
    Math.max(width, height) > 2560
      ? image.resize(width > height ? { width: 2560 } : { height: 2560 })
      : image;
  const jpeg = resized.toJPEG(90);
  await writeFile(wallpaperPath(), jpeg);
  return 'data:image/jpeg;base64,' + jpeg.toString('base64');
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
      throw new Error('请在 macOS「系统设置 › 通用 › 登录项」中允许 Delion Bot，然后返回重试。');
    if (actual.openAtLogin !== enabled || (!enabled && actual.status === 'requires-approval'))
      throw new Error(
        `macOS 未能${enabled ? '开启' : '关闭'}登录时启动，请在「系统设置 › 通用 › 登录项」中检查 Delion Bot。`,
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
