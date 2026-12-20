import { BrowserWindow, session, shell, type WebContents } from 'electron';
import { EventEmitter } from 'node:events';
import { defineModule } from '../../app/module';
import {
  getAgentInstruction,
  setAgentInstruction,
  personalization,
  savePersonalization,
} from '../../core/agent/prompt/instruction';
import { sessionPreferences } from '../../core/agent/session/store';
import { hostPorts } from '../../core/ports';
import { implement } from '../../core/protocol/contract';
import { appearanceSchema, settingsContract } from './contract';
import { settingsSchema } from './data/schema';
import { exportUserData } from './main/backup';
import { storageUsage, clearCaches } from './main/cache';
import {
  getKeybindingOverrides,
  desktopPreferences,
  getTaskNotificationPrefs,
  normalizeFontSize,
  readSetting,
  resetKeybindingOverrides,
  savedFontSize,
  savedIcon,
  savedTheme,
  savedZoom,
  savedWallpaperMode,
  setKeybindingOverrides,
  setTaskNotificationPrefs,
  writeSetting,
} from './main/prefs';
import {
  chooseWallpaper,
  openAtLogin,
  setOpenAtLogin,
  setTheme,
  setZoom,
  wallpaper,
  setWallpaper,
} from './main/system';

export { readSetting, savedIcon, savedTheme, savedZoom, writeSetting } from './main/prefs';
export { applyTheme } from './main/system';
export { settingsSearch } from './main/search';
export { notifyRunFinished, notifyScheduleFailed } from './main/task-notify';
export { desktopPreferences };
export const desktopEvents = new EventEmitter();

export const settingsModule = defineModule({
  id: 'settings',
  schema: settingsSchema,
  start: () => {
    if (readSetting('auto-clean') === '1')
      void session.defaultSession
        .clearCache()
        .catch((error: unknown) => console.error('清理网络缓存失败', error));
  },
  ipc: implement(settingsContract, {
    personalization,
    setPersonalization: savePersonalization,
    appearance: () => {
      try {
        return appearanceSchema.parse(JSON.parse(readSetting('appearance') ?? '{}'));
      } catch {
        return appearanceSchema.parse({});
      }
    },
    setAppearance: (next) => {
      writeSetting('appearance', JSON.stringify(next));
      return next;
    },
    wallpaper,
    chooseWallpaper,
    setWallpaper,
    wallpaperMode: savedWallpaperMode,
    setWallpaperMode: (mode) => {
      writeSetting('wallpaper-mode', mode);
      return mode;
    },
    desktop: desktopPreferences,
    setDesktop: (prefs) => {
      writeSetting('desktop', JSON.stringify(prefs));
      desktopEvents.emit('change', prefs);
      return prefs;
    },
    openNotificationSettings: () =>
      shell.openExternal(
        process.platform === 'win32'
          ? 'ms-settings:notifications'
          : 'x-apple.systempreferences:com.apple.Notifications-Settings.extension',
      ),
    sessionPreferences,
    setSessionPreferences: (patch) => {
      const next = { ...sessionPreferences(), ...patch };
      writeSetting('session-preferences', JSON.stringify(next));
      return next;
    },
    theme: savedTheme,
    setTheme,
    icon: savedIcon,
    setIcon: (icon) => {
      writeSetting('icon', icon);
      return icon;
    },
    zoom: savedZoom,
    setZoom,
    fontSize: savedFontSize,
    setFontSize: (value) => {
      const size = normalizeFontSize(value);
      writeSetting('font-size', String(size));
      return size;
    },
    openAtLogin,
    setOpenAtLogin,
    taskNotifications: getTaskNotificationPrefs,
    setTaskNotifications: setTaskNotificationPrefs,
    keybindings: getKeybindingOverrides,
    setKeybindings: setKeybindingOverrides,
    resetKeybindings: resetKeybindingOverrides,
    instruction: getAgentInstruction,
    setInstruction: setAgentInstruction,
    exportData: () => {
      const client = hostPorts().workspaceClient();
      return exportUserData(client && BrowserWindow.fromWebContents(client as WebContents));
    },
    storageUsage: async () => {
      const { count } = hostPorts()
        .database()
        .prepare(
          'SELECT COUNT(*) AS count FROM sessions WHERE parent_id IS NULL AND message_count > 0',
        )
        .get() as { count: number };
      return { ...(await storageUsage()), count, directory: hostPorts().paths.userData() };
    },
    openDataDirectory: () => hostPorts().desktop.open(hostPorts().paths.userData()),
    autoClean: () => readSetting('auto-clean') === '1',
    setAutoClean: (enabled) => {
      writeSetting('auto-clean', enabled ? '1' : '0');
      return enabled;
    },
    clearCache: clearCaches,
  }),
});
