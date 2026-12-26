import { createHash } from 'node:crypto';
import {
  type BigIntStats,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { hostPorts } from '../../ports';

export type FileScope = 'user' | 'project' | 'local';
export interface Location {
  scope: FileScope;
  path: string;
  root?: string;
}

const maxBytes = 256 * 1024;

export function userLocation(userData?: string): Location {
  const override = process.env.NISYRO_CONFIG_FILE;
  return {
    scope: 'user',
    path: override || join(userData ?? hostPorts().paths.userData(), 'settings.json'),
  };
}

export function projectLocations(root: string): Location[] {
  return [
    { scope: 'project', root, path: join(root, '.nisyro', 'settings.json') },
    { scope: 'local', root, path: join(root, '.nisyro', 'settings.local.json') },
  ];
}

function validDirectory({ root, path }: Location) {
  if (!root) return true;
  const dir = lstatSync(dirname(path), { throwIfNoEntry: false });
  return (
    !dir ||
    (dir.isDirectory() &&
      !relative(join(realpathSync(root), '.nisyro'), realpathSync(dirname(path))))
  );
}

function matchesFile(path: string, opened: BigIntStats) {
  const entry = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  return (
    entry?.isFile() &&
    entry.nlink === 1n &&
    entry.dev === opened.dev &&
    entry.ino === opened.ino &&
    entry.size === opened.size &&
    entry.mtimeNs === opened.mtimeNs &&
    entry.ctimeNs === opened.ctimeNs
  );
}

export function readPreferenceFile(location: Location) {
  const { path } = location;
  const result = (text: string | null, error?: 'unreadable' | 'tooLarge' | 'invalidPath') => ({
    scope: location.scope,
    path,
    text,
    revision: text === null ? null : createHash('sha256').update(text).digest('hex'),
    error,
  });
  try {
    if (!isAbsolute(path) || !path.toLowerCase().endsWith('.json'))
      return result(null, 'invalidPath');
    if (!validDirectory(location)) return result(null, 'invalidPath');
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd, { bigint: true });
      if (!stat.isFile() || stat.nlink !== 1n || !matchesFile(path, stat))
        return result(null, 'unreadable');
      if (stat.size > maxBytes) return result(null, 'tooLarge');
      const size = Number(stat.size);
      const bytes = Buffer.alloc(size + 1);
      let offset = 0;
      while (offset < bytes.length) {
        const n = readSync(fd, bytes, offset, bytes.length - offset, null);
        if (!n) break;
        offset += n;
      }
      if (offset !== size || !matchesFile(path, stat)) return result(null, 'unreadable');
      if (!validDirectory(location)) return result(null, 'invalidPath');
      return result(
        new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
          bytes.subarray(0, offset),
        ),
      );
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return result(null);
    return result(null, 'unreadable');
  }
}
