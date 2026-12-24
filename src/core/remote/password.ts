import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { protectSecret } from '../data/diagnostics/redact';
import { hostPorts } from '../ports';
import { t } from '../protocol/i18n';

const sessionPasswords = new Map<string, string>();

export function hasSessionPassword(id: string): boolean {
  return sessionPasswords.has(id);
}

export function readPassword(id: string): string {
  const password = sessionPasswords.get(id) ?? hostPorts().secrets.read(`ssh-${id}`);
  if (!password) throw new Error(t('remotes.password_required'));
  protectSecret(password);
  return password;
}

export async function storePassword(
  id: string,
  password: string,
  remember: boolean,
): Promise<void> {
  if (remember) {
    await hostPorts().secrets.write(`ssh-${id}`, password);
    sessionPasswords.delete(id);
  } else {
    await hostPorts().secrets.remove(`ssh-${id}`);
    sessionPasswords.set(id, password);
  }
}

export async function forgetPassword(id: string): Promise<void> {
  await hostPorts().secrets.remove(`ssh-${id}`);
  sessionPasswords.delete(id);
}

export function sshEnvironment(id?: string): NodeJS.ProcessEnv {
  if (!id) return process.env;
  const password = readPassword(id);
  const windows = process.platform === 'win32';
  const name = `nisyro-${randomUUID()}`;
  const directory = windows ? null : mkdtempSync('/tmp/nisyro-');
  const pipe = windows ? `\\\\.\\pipe\\${name}` : `${directory}/askpass`;
  const server = createServer((socket) => {
    server.close();
    socket.on('error', () => socket.destroy());
    socket.end(password);
  });
  server.maxConnections = 1;
  server.on('error', () => server.close());
  server.listen(pipe);
  server.unref();
  const expiry = setTimeout(() => server.close(), 30000);
  expiry.unref();
  server.once('close', () => {
    clearTimeout(expiry);
    if (directory) rmdirSync(directory);
  });
  return {
    ...process.env,
    SSH_ASKPASS: join(
      hostPorts().paths.bundled('scopedfs'),
      windows ? 'ssh-askpass.exe' : 'ssh-askpass',
    ),
    SSH_ASKPASS_REQUIRE: 'force',
    NISYRO_ASKPASS_PIPE: pipe,
  };
}
