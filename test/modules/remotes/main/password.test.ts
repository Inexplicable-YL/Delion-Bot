import Database from 'better-sqlite3';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';
import { provideTestHostPorts } from '../../../core/host-mock';
import { readPassword, sshEnvironment } from '../../../../src/core/remote/password';
import { sshBaseArguments } from '../../../../src/core/remote/transport';
import { remotesSchema } from '../../../../src/modules/remotes/data/schema';
import {
  listRemotes,
  removeRemote,
  saveRemote,
  targetOf,
} from '../../../../src/modules/remotes/main/api';

it('keeps credentials out of connection data and binds reuse to the original destination', async () => {
  const db = new Database(':memory:');
  for (const sql of remotesSchema.tables) db.exec(sql);
  db.exec('CREATE TABLE workspace_entries (id TEXT, remote_id TEXT, kind TEXT)');
  const secrets = new Map<string, string>();
  const write = vi.fn((id: string, value: string) => {
    secrets.set(id, value);
    return Promise.resolve();
  });
  provideTestHostPorts({
    database: () => db,
    secrets: {
      write,
      read: (id) => secrets.get(id) ?? null,
      remove: (id) => {
        secrets.delete(id);
        return Promise.resolve();
      },
    },
  });
  const password = ' ssh test 密码 & % ';
  const host = 'tester@host';
  const saved = await saveRemote({ host, password, rememberPassword: false });
  const target = targetOf({ remoteId: saved.id, host: 'other' });
  expect(target.host).toBe(host);
  expect(write).not.toHaveBeenCalled();
  expect(
    JSON.stringify([
      listRemotes(),
      target,
      db.prepare('SELECT * FROM remotes').all(),
      sshBaseArguments(target),
    ]),
  ).not.toContain(password);
  await expect(
    saveRemote({ id: saved.id, host, port: 2022, rememberPassword: true }),
  ).rejects.toThrow();
  expect(listRemotes()).toEqual([saved]);
  await saveRemote({ id: saved.id, host, rememberPassword: true });
  expect([...secrets.values()]).toEqual([password]);
  await saveRemote({ id: saved.id, host, rememberPassword: false });
  expect(secrets.size).toBe(0);
  expect(readPassword(target.credentialRef!)).toBe(password);
  await saveRemote({ id: saved.id, host, keyPath: 'identity' });
  expect(() => readPassword(target.credentialRef!)).toThrow();
  await saveRemote({ id: saved.id, host, password, rememberPassword: true });
  await removeRemote(saved.id);
  expect(secrets.size).toBe(0);
  db.close();
});

it.skipIf(process.platform === 'linux')(
  'hands off a password only for an SSH password prompt',
  async () => {
    const db = new Database(':memory:');
    for (const sql of remotesSchema.tables) db.exec(sql);
    provideTestHostPorts({ database: () => db });
    const password = ' ssh test 密码 & % ';
    const saved = await saveRemote({ host: 'tester@host', password, rememberPassword: false });
    const env = sshEnvironment(targetOf(saved).credentialRef);
    expect(Object.values(env)).not.toContain(password);
    const ask = (prompt: string) =>
      promisify(execFile)(env.SSH_ASKPASS!, [prompt], { env, windowsHide: true, timeout: 5000 });
    await expect(ask('Confirm host key?')).rejects.toThrow();
    await expect(ask("tester@host's password: ")).resolves.toMatchObject({ stdout: password });
    await saveRemote({ id: saved.id, host: saved.host });
    db.close();
  },
);
