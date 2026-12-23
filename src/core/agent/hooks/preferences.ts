import type { HookSettings } from '../../protocol/hook-preferences';
import { hostPorts } from '../../ports';
import { hookSettings, writeHookSetting } from './settings';
import { retirePolicies } from './permission-updates';

export function replaceHookSettings(settings: HookSettings) {
  const db = hostPorts().database();
  db.transaction(() => {
    const previous = hookSettings();
    retirePolicies(previous.rules, settings.enabled ? settings.rules : []);
    writeHookSetting('agent-hooks', settings);
  })();
  return settings;
}
