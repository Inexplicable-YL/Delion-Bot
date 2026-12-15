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

it('PTC 独立于基础能力，关闭后保留脚本偏好并禁止配置', () => {
  database.exec('CREATE TABLE workspace_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  const script = 'save_run_code_script';
  const ptc = domainTools('ptc');
  expect(readDisabledTools().has(script)).toBe(true);
  setBuiltinCapabilities(domainTools('core'), false);
  expect(readDisabledTools().has('run_code')).toBe(false);
  setBuiltinCapabilities(ptc, false);
  expect(() => setBuiltinCapabilities([script], true)).toThrow();
  expect(setBuiltinCapabilities(ptc, true)).toContainEqual(
    expect.objectContaining({ name: script, enabled: false }),
  );
  setBuiltinCapabilities([script], true);
  expect(setBuiltinCapabilities(ptc, false)).toContainEqual(
    expect.objectContaining({ name: script, enabled: true }),
  );
  expect(() => setBuiltinCapabilities([script], false)).toThrow();
  expect(setBuiltinCapabilities(['run_code'], true)).toContainEqual(
    expect.objectContaining({ name: script, enabled: true }),
  );
});
