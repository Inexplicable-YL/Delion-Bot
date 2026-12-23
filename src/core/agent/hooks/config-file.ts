import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, unlink } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { hostPorts } from '../../ports';

const maxFileBytes = 256 * 1024;

export interface HookLocation {
  projectId: string | null;
  root: string;
  directory: string;
  path: string;
  data: string;
}

export function digest(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

export function hookLocation(projectId: string | null, cwd?: string): HookLocation {
  const storage = hostPorts().paths.storage();
  const project = projectId !== null;
  const root = project
    ? (cwd ??
      hostPorts()
        .projects.local()
        .find((entry) => entry.id === projectId)?.path)
    : storage;
  if (!root) throw new Error('HOOK_PROJECT_UNAVAILABLE');
  const directory = project ? join(root, '.nisyro') : root;
  return {
    projectId,
    root,
    directory,
    path: join(directory, 'hooks.json'),
    data: join(storage, 'hook-data', project ? digest(projectId) : 'user'),
  };
}

async function checkDirectory(location: HookLocation) {
  const actual = await realpath(location.directory);
  const root = await realpath(location.root);
  const expected = location.projectId === null ? root : join(root, '.nisyro');
  if (relative(actual, expected)) throw new Error('HOOK_CONFIG_OUTSIDE_SCOPE');
  return actual;
}

function missing(error: unknown) {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

export async function readHookFile(location: HookLocation) {
  try {
    const directory = await checkDirectory(location);
    const path = join(directory, 'hooks.json');
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    try {
      const stat = await file.stat();
      const entry = await lstat(path);
      if (!stat.isFile() || !entry.isFile()) throw new Error('HOOK_CONFIG_NOT_FILE');
      if (stat.dev !== entry.dev || stat.ino !== entry.ino) throw new Error('HOOK_CONFIG_CHANGED');
      if (stat.size > maxFileBytes) throw new Error('HOOK_CONFIG_TOO_LARGE');
      const buffer = Buffer.alloc(stat.size + 1);
      let count = 0;
      while (count < buffer.length) {
        const { bytesRead } = await file.read(buffer, count, buffer.length - count);
        if (!bytesRead) break;
        count += bytesRead;
      }
      if (count !== stat.size) throw new Error('HOOK_CONFIG_CHANGED');
      return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, count));
    } finally {
      await file.close();
    }
  } catch (error) {
    if (missing(error)) return null;
    if (error instanceof Error && 'code' in error && error.code === 'ELOOP')
      throw new Error('HOOK_CONFIG_NOT_FILE');
    throw error;
  }
}

export function checkHookFileSize(text: string) {
  if (Buffer.byteLength(text) > maxFileBytes) throw new Error('HOOK_CONFIG_TOO_LARGE');
}

export async function replaceHookFile(
  location: HookLocation,
  previous: string | null,
  text: string,
) {
  checkHookFileSize(text);
  await mkdir(location.directory, { recursive: true, mode: 0o700 });
  const directory = await checkDirectory(location);
  const temp = resolve(directory, '.hooks-' + randomUUID() + '.tmp');
  const file = await open(temp, 'wx', 0o600);
  try {
    try {
      await file.writeFile(text);
      await file.sync();
    } finally {
      await file.close();
    }
    if ((await readHookFile(location)) !== previous) throw new Error('HOOK_CONFIG_CHANGED');
    await rename(temp, join(directory, 'hooks.json'));
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
}
