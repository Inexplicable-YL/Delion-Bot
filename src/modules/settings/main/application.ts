import { z } from 'zod';
import { readPreferenceFile, userLocation } from '../../../core/agent/session/preference-file';
import { parsePreferences, type Issue } from '../../../core/agent/session/preference-values';
import { inspectPreferences, type PreferenceInput } from '../../../core/agent/session/preferences';
import {
  themeSchema,
  localeSchema,
  zoomSchema,
  fontSizeMin,
  fontSizeMax,
  appearanceSchema,
  desktopSchema,
  wallpaperModeSchema,
  taskNotificationsSchema,
  keybindingOverridesSchema,
} from '../contract';

const fields = {
  locale: localeSchema,
  theme: themeSchema,
  zoom: zoomSchema,
  fontSize: z.int().min(fontSizeMin).max(fontSizeMax),
  appearance: appearanceSchema.strict(),
  desktop: desktopSchema.strict(),
  wallpaperMode: wallpaperModeSchema,
  taskNotifications: taskNotificationsSchema.strict(),
  keybindings: keybindingOverridesSchema,
  autoClean: z.boolean(),
};
const databaseKey = (key: string) => key.replace(/[A-Z]/g, (letter) => '-' + letter.toLowerCase());
const variable = (key: string) =>
  'NISYRO_APP_' + databaseKey(key).replaceAll('-', '_').toUpperCase();
type Override = { key: string; variable: string; value: string; source: 'user' | 'environment' };
const active = new Map<string, Override>();

function applicationSettings(text: string, env: NodeJS.ProcessEnv) {
  const { application } = parsePreferences(text);
  const issues: Issue[] = [];
  const overrides = new Map<string, Override>();
  function apply(key: string, input: unknown, source: Override['source']) {
    const field = source === 'user' ? 'application.' + key : variable(key);
    if (!Object.hasOwn(fields, key)) {
      issues.push({ field, reason: 'unknown' });
      return;
    }
    const result = fields[key as keyof typeof fields].safeParse(input);
    if (!result.success) {
      issues.push({ field, reason: 'invalid' });
      return;
    }
    const data = result.data;
    const value =
      typeof data === 'object'
        ? JSON.stringify(data)
        : typeof data === 'boolean'
          ? String(Number(data))
          : String(data);
    overrides.set(databaseKey(key), {
      key: 'application.' + key,
      variable: variable(key),
      value,
      source,
    });
  }
  for (const [key, value] of Object.entries(application)) apply(key, value, 'user');
  for (const key of Object.keys(fields)) {
    const raw = env[variable(key)];
    if (raw === undefined) continue;
    let value: unknown = raw;
    if (!['theme', 'locale', 'wallpaperMode'].includes(key)) {
      try {
        value = JSON.parse(raw);
      } catch {
        value = undefined;
      }
    }
    apply(key, value, 'environment');
  }
  return { issues, overrides };
}

export function loadApplicationSettings(userData: string) {
  const file = readPreferenceFile(userLocation(userData));
  const { overrides } = applicationSettings(file.text ?? '{}', process.env);
  active.clear();
  for (const [key, value] of overrides) active.set(key, value);
  return active.get('locale')?.value;
}

export function applicationOverride(key: string) {
  return active.get(key);
}

export function inspectSettings(input: PreferenceInput) {
  const info = inspectPreferences(null, input);
  const user = info.files.find((file) => file.scope === 'user');
  const { issues, overrides } = applicationSettings(user?.text ?? '{}', process.env);
  if (user) user.issues.push(...issues);
  return { ...info, fields: [...overrides.values(), ...info.fields] };
}
