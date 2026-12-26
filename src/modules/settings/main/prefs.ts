import { z } from 'zod';
import { applicationOverride } from './application';
import { t } from '../../../core/protocol/i18n';
import { hostPorts } from '../../../core/ports';
import { isAccelerator, isShortcutActionId, type KeybindingOverrides } from '../keybindings';
import {
  fontSizeDefault,
  desktopSchema,
  fontSizeMax,
  fontSizeMin,
  localeSchema,
  taskNotificationsSchema,
  themeSchema,
  zoomSchema,
  wallpaperModeSchema,
  type LocalePreference,
  type TaskNotificationPrefs,
  type ThemePreference,
  type ZoomPreference,
} from '../contract';

const openAtLoginSchema = z
  .string()
  .transform((value) => value === '1')
  .catch(false);

export function readSetting(key: string): string | undefined {
  const override = applicationOverride(key);
  if (override) return override.value;
  const row = hostPorts()
    .database()
    .prepare('SELECT value FROM workspace_settings WHERE key=?')
    .get(key) as { value: string } | undefined;
  return row?.value;
}

export function writeSetting(key: string, value: string): void {
  const override = applicationOverride(key);
  if (override)
    throw new Error(
      t('settings.config_override', {
        field: override.source === 'environment' ? override.variable : override.key,
      }),
    );
  hostPorts()
    .database()
    .prepare('INSERT OR REPLACE INTO workspace_settings VALUES (?, ?)')
    .run(key, value);
}

export function savedTheme(): ThemePreference {
  return themeSchema.catch('system').parse(readSetting('theme'));
}

export function desktopPreferences() {
  try {
    return desktopSchema.parse(JSON.parse(readSetting('desktop') ?? '{}'));
  } catch {
    return desktopSchema.parse({});
  }
}

export function savedLocale(): LocalePreference {
  return localeSchema.catch('zh-CN').parse(readSetting('locale'));
}

export function savedZoom(): ZoomPreference {
  return zoomSchema.catch(1).parse(Number(readSetting('zoom')));
}

export function savedWallpaperMode() {
  return wallpaperModeSchema.catch('gradient').parse(readSetting('wallpaper-mode'));
}

export function normalizeFontSize(value: unknown): number {
  const size = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(size)) return fontSizeDefault;
  return Math.min(fontSizeMax, Math.max(fontSizeMin, Math.round(size)));
}

export function savedFontSize(): number {
  return normalizeFontSize(readSetting('font-size') ?? fontSizeDefault);
}

export function savedOpenAtLogin(): boolean {
  return openAtLoginSchema.parse(readSetting('open-at-login'));
}

const taskNotificationsDefaults: TaskNotificationPrefs = { completed: true, failed: true };

export function getTaskNotificationPrefs(): TaskNotificationPrefs {
  const raw = readSetting('task-notifications');
  if (raw === undefined) return { ...taskNotificationsDefaults };
  try {
    return taskNotificationsSchema.catch({ ...taskNotificationsDefaults }).parse(JSON.parse(raw));
  } catch {
    return { ...taskNotificationsDefaults };
  }
}

export function setTaskNotificationPrefs(prefs: TaskNotificationPrefs): TaskNotificationPrefs {
  writeSetting('task-notifications', JSON.stringify(prefs));
  return prefs;
}

const keybindingOverridesDefaults: KeybindingOverrides = {};

export function getKeybindingOverrides(): KeybindingOverrides {
  const raw = readSetting('keybindings');
  if (raw === undefined) return { ...keybindingOverridesDefaults };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ...keybindingOverridesDefaults };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ...keybindingOverridesDefaults };
  }
  const overrides: KeybindingOverrides = {};
  for (const [id, value] of Object.entries(parsed)) {
    if (!isShortcutActionId(id)) continue;
    if (value === null || isAccelerator(value)) overrides[id] = value;
  }
  return overrides;
}

export function setKeybindingOverrides(patch: KeybindingOverrides): KeybindingOverrides {
  const next = { ...getKeybindingOverrides(), ...patch };
  writeSetting('keybindings', JSON.stringify(next));
  return next;
}

export function resetKeybindingOverrides(): KeybindingOverrides {
  writeSetting('keybindings', JSON.stringify(keybindingOverridesDefaults));
  return { ...keybindingOverridesDefaults };
}
