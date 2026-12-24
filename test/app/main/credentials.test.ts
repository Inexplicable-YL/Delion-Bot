import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { electronPorts, hydrateSecrets } from '../../../src/app/main/host-electron';
import { CredentialDecryptionError, provideHostPorts } from '../../../src/core/ports';

const storage = vi.hoisted(() => ({ directory: '', available: true }));
vi.mock('electron', () => ({
  app: { getPath: () => storage.directory },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => storage.available,
    encryptStringAsync: async (text: string) => Buffer.from(`test-sealed:${text}`),
    decryptStringAsync: async (sealed: Buffer) => {
      const text = sealed.toString();
      if (!text.startsWith('test-sealed:')) throw new Error('ciphertext cannot be decrypted');
      return { result: text.slice('test-sealed:'.length), shouldReEncrypt: false };
    },
  },
}));

beforeEach(async () => {
  storage.directory = mkdtempSync(join(tmpdir(), 'nisyro-credentials-test-'));
  storage.available = true;
  await hydrateSecrets();
  provideHostPorts(electronPorts);
});
afterEach(() => {
  for (const file of readdirSync(storage.directory)) unlinkSync(join(storage.directory, file));
  rmdirSync(storage.directory);
});

describe('sealed credential recovery', () => {
  it('loads existing sealed credentials for synchronous reads at startup', async () => {
    writeFileSync(join(storage.directory, 'test-secret.bin'), 'test-sealed:stored-token');
    await hydrateSecrets();
    expect(electronPorts.secrets.read('test-secret')).toBe('stored-token');
  });

  it('preserves an unreadable file and gives an actionable error without leaking its content', async () => {
    const path = join(storage.directory, 'test-secret.bin');
    writeFileSync(path, 'unreadable-test-ciphertext');
    await hydrateSecrets();
    expect(() => electronPorts.secrets.read('test-secret')).toThrow(CredentialDecryptionError);
    expect(() => electronPorts.secrets.read('test-secret')).toThrow('请在设置中重新配置');
    expect(readFileSync(path).toString()).toBe('unreadable-test-ciphertext');
  });

  it('backs up unreadable ciphertext before replacing it, leaving no temporary files', async () => {
    writeFileSync(join(storage.directory, 'test-secret.bin'), 'old-test-ciphertext');
    await electronPorts.secrets.write('test-secret', 'new-test-token');
    expect(electronPorts.secrets.read('test-secret')).toBe('new-test-token');
    const backups = readdirSync(storage.directory).filter((name) => name.endsWith('.bak'));
    expect(backups).toHaveLength(1);
    expect(readFileSync(join(storage.directory, backups[0]!)).toString()).toBe(
      'old-test-ciphertext',
    );
    expect(readdirSync(storage.directory).some((name) => name.endsWith('.tmp'))).toBe(false);
  });

  it('does not replace or back up files when encryption is unavailable', async () => {
    const path = join(storage.directory, 'test-secret.bin');
    writeFileSync(path, 'old-test-ciphertext');
    storage.available = false;
    await expect(electronPorts.secrets.write('test-secret', 'new-test-token')).rejects.toThrow(
      '当前系统不支持凭据加密存储',
    );
    expect(existsSync(path)).toBe(true);
    expect(readdirSync(storage.directory)).toEqual(['test-secret.bin']);
  });
});
