import { app, session } from 'electron';
import { lstat, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { CacheClearResult } from '../contract';

export const cacheDirectoryNames = new Set([
  'Cache',
  'Code Cache',
  'GPUCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'ShaderCache',
  'GrShaderCache',
  'CacheStorage',
  'ScriptCache',
  'Crashpad',
  'logs',
]);

export async function storageUsage() {
  const root = app.getPath('userData');
  const usage = { sessions: 0, cache: 0, other: 0 };
  const visit = async (directory: string, category: keyof typeof usage) => {
    for (const name of await readdir(directory)) {
      const path = join(directory, name);
      try {
        const info = await lstat(path);
        if (info.isSymbolicLink()) continue;
        if (!info.isDirectory()) usage[category] += info.size;
        else if (cacheDirectoryNames.has(name)) await visit(path, 'cache');
        else if (path === join(root, 'pi', 'sessions')) await visit(path, 'sessions');
        else await visit(path, category);
      } catch {
        continue;
      }
    }
  };
  await visit(root, 'other');
  return usage;
}

async function removeCaches(directory: string): Promise<boolean> {
  let names: string[];
  try {
    names = await readdir(directory);
  } catch {
    return true;
  }
  let blocked = false;
  for (const name of names) {
    const path = join(directory, name);
    try {
      const info = await lstat(path);
      if (info.isSymbolicLink() || !info.isDirectory()) continue;
      if (cacheDirectoryNames.has(name)) await rm(path, { recursive: true, force: true });
      else blocked = (await removeCaches(path)) || blocked;
    } catch {
      blocked = true;
    }
  }
  return blocked;
}

async function releaseSessions() {
  const partitions = await readdir(join(app.getPath('userData'), 'Partitions')).catch(() => []);
  for (const partition of [undefined, ...partitions.map((name) => `persist:${name}`)]) {
    const target = partition ? session.fromPartition(partition) : session.defaultSession;
    await Promise.all([
      target.clearCache(),
      target.clearCodeCaches({}),
      target.clearStorageData({ storages: ['cachestorage', 'shadercache'] }),
    ]).catch(() => {});
  }
}

export function cacheSize(): Promise<number> {
  return storageUsage().then(({ cache }) => cache);
}

export async function clearCaches(): Promise<CacheClearResult> {
  const root = app.getPath('userData');
  const before = await cacheSize();
  await releaseSessions();
  const blocked = await removeCaches(root);
  return { freed: Math.max(0, before - (await cacheSize())), blocked };
}
