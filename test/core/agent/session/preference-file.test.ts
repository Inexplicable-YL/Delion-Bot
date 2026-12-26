import { linkSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import {
  readPreferenceFile,
  userLocation,
} from '../../../../src/core/agent/session/preference-file';

const afterRead = vi.hoisted(() => vi.fn());
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return {
    ...fs,
    readSync(...args: Parameters<typeof fs.readSync>) {
      const count = fs.readSync(...args);
      afterRead();
      return count;
    },
  };
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'nisyro-config-read-'));
  vi.stubEnv('NISYRO_CONFIG_FILE', undefined);
  const location = userLocation(root);
  writeFileSync(location.path, '{"version":1}');
  return { root, location };
}

afterEach(() => {
  vi.unstubAllEnvs();
  afterRead.mockReset();
});

it('discards the contents and digest if the path is replaced during a read', () => {
  const { root, location } = fixture();
  try {
    afterRead.mockImplementationOnce(() => {
      renameSync(location.path, join(root, 'previous.json'));
      writeFileSync(location.path, '{"version":2}');
    });
    expect(readPreferenceFile(location)).toMatchObject({
      text: null,
      revision: null,
      error: 'unreadable',
    });
    expect(readPreferenceFile(location).text).toBe('{"version":2}');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('refuses a settings file with another hard link', () => {
  const { root, location } = fixture();
  try {
    linkSync(location.path, join(root, 'alias.json'));
    expect(readPreferenceFile(location)).toMatchObject({ text: null, error: 'unreadable' });
    expect(afterRead).not.toHaveBeenCalled();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
