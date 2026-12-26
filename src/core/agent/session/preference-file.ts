import { createHash } from 'node:crypto';
import {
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
    const entry = lstatSync(path, { throwIfNoEntry: false });
    if (!entry) return result(null);
    if (!entry.isFile() || entry.nlink !== 1) return result(null, 'unreadable');
    if (entry.size > maxBytes) return result(null, 'tooLarge');
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (
        !stat.isFile() ||
        stat.dev !== entry.dev ||
        stat.ino !== entry.ino ||
        stat.size !== entry.size
      )
        return result(null, 'unreadable');
      const bytes = Buffer.alloc(entry.size + 1);
      let offset = 0;
      while (offset < bytes.length) {
        const n = readSync(fd, bytes, offset, bytes.length - offset, null);
        if (!n) break;
        offset += n;
      }
      if (offset !== entry.size) return result(null, 'unreadable');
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
