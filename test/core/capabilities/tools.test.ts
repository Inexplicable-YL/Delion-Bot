import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import {
  domainTools,
  readDisabledTools,
  setBuiltinCapabilities,
} from '../../../src/core/capabilities/tools';
import { provideTestHostPorts } from '../host-mock';

const database = new DatabaseSync(':memory:');
provideTestHostPorts({ database: () => database as never });

it('脚本复用仅在 PTC 开启时可配置，切换基础能力保留单独设置', () => {
  database.exec('CREATE TABLE workspace_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  const script = 'save_run_code_script';
  const core = domainTools('core');
  expect(readDisabledTools().has(script)).toBe(true);
  setBuiltinCapabilities(core, false);
  expect(() => setBuiltinCapabilities([script], true)).toThrow();
  expect(setBuiltinCapabilities(core, true)).toContainEqual(
    expect.objectContaining({ name: script, enabled: false }),
  );
  setBuiltinCapabilities([script], true);
  expect(setBuiltinCapabilities(['run_code'], false).some(({ name }) => name === script)).toBe(
    false,
  );
  expect(setBuiltinCapabilities(['run_code'], true)).toContainEqual(
    expect.objectContaining({ name: script, enabled: true }),
  );
});
