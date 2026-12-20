import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { provideTestHostPorts } from '../../../core/host-mock';
import { savedLocale } from '../../../../src/modules/settings/main/prefs';

let database: DatabaseSync;

provideTestHostPorts({ database: () => database as never });

beforeEach(() => {
  database = new DatabaseSync(':memory:');
  database.exec('CREATE TABLE workspace_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
});

describe('interface locale preference', () => {
  it('defaults to Simplified Chinese', () => {
    expect(savedLocale()).toBe('zh-CN');
  });

  it('reads English and falls back on unknown stored values', () => {
    database.prepare("INSERT INTO workspace_settings VALUES ('locale', 'en-US')").run();
    expect(savedLocale()).toBe('en-US');
    database.prepare("UPDATE workspace_settings SET value='fr-FR' WHERE key='locale'").run();
    expect(savedLocale()).toBe('zh-CN');
  });
});
