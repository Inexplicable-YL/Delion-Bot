import { hostPorts } from '../../ports';
import { hookSettingsSchema, type HookSettings } from '../../protocol/hook-preferences';

export function readHookSetting(key: string) {
  const row = hostPorts()
    .database()
    .prepare('SELECT value FROM workspace_settings WHERE key=?')
    .get(key) as { value: string } | undefined;
  return row?.value;
}

export function writeHookSetting(key: string, value: unknown) {
  hostPorts()
    .database()
    .prepare('INSERT OR REPLACE INTO workspace_settings VALUES (?, ?)')
    .run(key, JSON.stringify(value));
}

export function hookSettings(): HookSettings {
  const raw = readHookSetting('agent-hooks');
  return raw ? hookSettingsSchema.parse(JSON.parse(raw)) : { enabled: true, rules: [] };
}
