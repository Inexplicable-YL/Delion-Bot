import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { provideTestHostPorts } from '../../../core/host-mock';
import {
  inspectSettings,
  loadApplicationSettings,
} from '../../../../src/modules/settings/main/application';
import {
  savedTheme,
  savedLocale,
  savedFontSize,
  desktopPreferences,
  writeSetting,
} from '../../../../src/modules/settings/main/prefs';

it('uses a launch snapshot, preserves stored preferences and reports invalid desktop fields', () => {
  const root = mkdtempSync(join(tmpdir(), 'nisyro-app-settings-'));
  const database = new DatabaseSync(':memory:');
  database.exec('CREATE TABLE workspace_settings (key TEXT PRIMARY KEY,value TEXT NOT NULL)');
  provideTestHostPorts({ database: () => database as never, paths: { userData: () => root } });
  const path = join(root, 'settings.json');
  try {
    vi.stubEnv('NISYRO_CONFIG_FILE', path);
    vi.stubEnv('NISYRO_APP_THEME', 'light');
    writeSetting('theme', 'system');
    writeFileSync(
      path,
      JSON.stringify({
        application: {
          locale: 'en-US',
          fontSize: 18,
          theme: 'dark',
          desktop: { tray: false },
          other: 1,
        },
      }),
    );
    expect(loadApplicationSettings(root)).toBe('en-US');
    expect(savedTheme()).toBe('light');
    expect(savedLocale()).toBe('en-US');
    expect(savedFontSize()).toBe(18);
    expect(desktopPreferences().tray).toBe(false);
    const data = inspectSettings({ userData: root });
    expect(data.files[0]?.issues).toContainEqual({ field: 'application.other', reason: 'unknown' });
    expect(data.fields.find((field) => field.key === 'application.theme')?.source).toBe(
      'environment',
    );
    expect(() => writeSetting('theme', 'dark')).toThrow('NISYRO_APP_THEME');
    writeFileSync(path, '{"application":{"zoom":5}}');
    expect(inspectSettings({ userData: root }).files[0]?.issues).toContainEqual({
      field: 'application.zoom',
      reason: 'invalid',
    });
    writeFileSync(path, '{}');
    expect(savedFontSize()).toBe(18);
    vi.stubEnv('NISYRO_APP_THEME', undefined);
    loadApplicationSettings(root);
    expect(savedTheme()).toBe('system');
    expect(savedFontSize()).toBe(16);
  } finally {
    database.close();
    rmSync(root, { recursive: true, force: true });
    vi.unstubAllEnvs();
  }
});
