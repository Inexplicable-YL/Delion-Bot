import { z } from 'zod';
import { hookAccessProcedures } from '../../core/protocol/hook-access';
import { hookAuditProcedures } from '../../core/protocol/hook-audit';
import { hookInspectionProcedures } from '../../core/protocol/hook-inspection';
import { hookFileProcedures } from '../../core/protocol/hook-file-settings';
import { hookSettingsSchema } from '../../core/protocol/hook-preferences';
import { defineContract } from '../../core/protocol/contract';
import { diagnosticsProcedures } from '../../core/protocol/diagnostics';
import {
  personalizationSchema,
  sessionPreferencesSchema,
} from '../../core/protocol/session-preferences';
import { isAccelerator, isShortcutActionId, type KeybindingOverrides } from './keybindings';

export * from './keybindings';

export type ThemePreference = 'system' | 'light' | 'dark';

export type IconPreference = 'white' | 'black';

export const localeSchema = z.enum(['zh-CN', 'en-US']);
export type LocalePreference = z.output<typeof localeSchema>;

export const zoomLevels = [0.9, 1, 1.1, 1.25, 1.5] as const;
export type ZoomPreference = (typeof zoomLevels)[number];

export const fontSizeMin = 12;
export const fontSizeMax = 20;
export const fontSizeDefault = 16;

export interface TaskNotificationPrefs {
  completed: boolean;
  failed: boolean;
}

export type SettingsSectionId =
  | 'general'
  | 'features'
  | 'appearance'
  | 'shortcuts'
  | 'storage'
  | 'diagnostics'
  | 'providers'
  | 'capabilities'
  | 'commands'
  | 'skills'
  | 'hooks'
  | 'mcp'
  | 'workspace'
  | 'review'
  | 'remotes'
  | 'sites'
  | 'archived'
  | 'about'
  | 'privacy'
  | 'terms';

export const settingsSectionLabels: Record<SettingsSectionId, string> = {
  general: 'settings.universal',
  features: 'settings.features',
  appearance: 'settings.appearance',
  shortcuts: 'settings.shortcuts',
  storage: 'settings.storage_space',
  diagnostics: 'settings.diagnostics',
  providers: 'settings.model_service',
  capabilities: 'settings.built_in_capabilities',
  commands: 'settings.personalization',
  skills: 'settings.skills',
  hooks: 'settings.hooks',
  mcp: 'MCP',
  workspace: 'settings.workspace',
  review: 'settings.code_review',
  remotes: 'settings.remote_connection',
  sites: 'settings.website_publishing',
  archived: 'settings.archived_conversation',
  about: 'settings.about',
  privacy: 'settings.privacy_policy',
  terms: 'settings.terms_of_use',
};

export type BackupResult =
  | { status: 'exported'; path: string; skipped: string[] }
  | { status: 'cancelled' }
  | { status: 'failed'; reason: string };

export interface CacheClearResult {
  freed: number;
  blocked: boolean;
}

export const themeSchema = z.enum(['system', 'light', 'dark']);
export const iconSchema = z.enum(['white', 'black']);
export const zoomSchema = z.literal(zoomLevels);
export const taskNotificationsSchema = z.object({ completed: z.boolean(), failed: z.boolean() });
export const desktopSchema = z.object({
  tray: z.boolean().default(true),
  keepAwake: z.boolean().default(false),
  notifications: z.boolean().default(true),
});
export type DesktopPreferences = z.output<typeof desktopSchema>;
const customColor = z
  .string()
  .regex(/^#[0-9a-f]{6}$/i)
  .nullable()
  .default(null);
export const appearanceSchema = z.object({
  palette: z.enum(['default', 'sand', 'slate']).default('default'),
  accent: z.enum(['default', 'green', 'violet', 'orange']).default('default'),
  uiFont: z.enum(['default', 'system', 'serif', 'yahei']).default('default'),
  codeFont: z.enum(['default', 'consolas', 'cascadia', 'menlo']).default('default'),
  codeSize: z.int().min(12).max(20).default(14),
  chatWidth: z.int().min(0).max(100).default(0),
  contrast: z.enum(['soft', 'default', 'strong']).default('default'),
  lightInk: customColor,
  lightPage: customColor,
  darkInk: customColor,
  darkPage: customColor,
});
export type AppearancePreferences = z.output<typeof appearanceSchema>;
export const wallpaperFrame = z.object({
  x: z.number().min(0).max(1).default(0.5),
  y: z.number().min(0).max(1).default(0.5),
  zoom: z.number().min(1).max(3).default(1),
});
const wallpaperSchema = wallpaperFrame.extend({
  src: z.string().regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/),
  width: z.int().positive(),
  height: z.int().positive(),
});
export type Wallpaper = z.output<typeof wallpaperSchema>;
export const wallpaperModeSchema = z.enum(['gradient', 'plain']);
export type WallpaperMode = z.output<typeof wallpaperModeSchema>;
export const keybindingOverridesSchema = z.record(
  z.string().refine(isShortcutActionId),
  z.union([z.null(), z.string().refine(isAccelerator)]),
);

export const settingsContract = defineContract('settings', {
  locale: { input: z.undefined(), output: localeSchema },
  setLocale: { input: localeSchema, output: localeSchema },
  hooks: { input: z.undefined(), output: hookSettingsSchema },
  setHooks: { input: hookSettingsSchema, output: hookSettingsSchema },
  ...hookFileProcedures,
  ...hookInspectionProcedures,
  ...hookAuditProcedures,
  ...hookAccessProcedures,
  clearHookHistory: { input: z.undefined(), output: z.void() },
  personalization: { input: z.undefined(), output: personalizationSchema },
  setPersonalization: { input: personalizationSchema.partial(), output: personalizationSchema },
  appearance: { input: z.undefined(), output: appearanceSchema },
  setAppearance: { input: appearanceSchema, output: appearanceSchema },
  wallpaper: { input: z.undefined(), output: wallpaperSchema.nullable() },
  chooseWallpaper: { input: z.undefined(), output: wallpaperSchema.nullable() },
  setWallpaper: { input: wallpaperSchema.nullable(), output: z.void() },
  wallpaperMode: { input: z.undefined(), output: wallpaperModeSchema },
  setWallpaperMode: { input: wallpaperModeSchema, output: wallpaperModeSchema },
  desktop: { input: z.undefined(), output: desktopSchema },
  setDesktop: { input: desktopSchema, output: desktopSchema },
  openNotificationSettings: { input: z.undefined(), output: z.void() },
  sessionPreferences: { input: z.undefined(), output: sessionPreferencesSchema },
  setSessionPreferences: {
    input: sessionPreferencesSchema.partial(),
    output: sessionPreferencesSchema,
  },
  theme: { input: z.undefined(), output: z.custom<ThemePreference>() },
  setTheme: { input: themeSchema, output: z.custom<ThemePreference>() },
  icon: { input: z.undefined(), output: z.custom<IconPreference>() },
  setIcon: { input: iconSchema, output: z.custom<IconPreference>() },
  zoom: { input: z.undefined(), output: z.custom<ZoomPreference>() },
  setZoom: { input: zoomSchema, output: z.custom<ZoomPreference>() },
  fontSize: { input: z.undefined(), output: z.number() },
  setFontSize: { input: z.number(), output: z.number() },
  openAtLogin: { input: z.undefined(), output: z.boolean() },
  setOpenAtLogin: { input: z.boolean(), output: z.boolean() },
  taskNotifications: { input: z.undefined(), output: z.custom<TaskNotificationPrefs>() },
  setTaskNotifications: {
    input: taskNotificationsSchema,
    output: z.custom<TaskNotificationPrefs>(),
  },
  keybindings: { input: z.undefined(), output: z.custom<KeybindingOverrides>() },
  setKeybindings: { input: keybindingOverridesSchema, output: z.custom<KeybindingOverrides>() },
  resetKeybindings: { input: z.undefined(), output: z.custom<KeybindingOverrides>() },
  instruction: { input: z.undefined(), output: z.string() },
  setInstruction: { input: z.string(), output: z.string() },
  exportData: { input: z.undefined(), output: z.custom<BackupResult>() },
  storageUsage: {
    input: z.undefined(),
    output: z.object({
      sessions: z.number(),
      cache: z.number(),
      other: z.number(),
      count: z.number(),
      directory: z.string(),
    }),
  },
  openDataDirectory: { input: z.undefined(), output: z.void() },
  autoClean: { input: z.undefined(), output: z.boolean() },
  setAutoClean: { input: z.boolean(), output: z.boolean() },
  clearCache: { input: z.undefined(), output: z.custom<CacheClearResult>() },
  ...diagnosticsProcedures,
});

declare module '../../app/module' {
  interface NavTargets {
    settings: { section: SettingsSectionId };
  }
}
