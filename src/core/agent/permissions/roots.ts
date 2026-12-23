import { realpathSync } from 'node:fs';
import { isAbsolute, join, parse, relative, sep } from 'node:path';
import { hostPorts } from '../../ports';
import { windowsDevice, sensitiveName } from './paths';

export function externalProtectedPaths(writable = false) {
  const windows = process.platform === 'win32';
  const { paths } = hostPorts();
  const system = windows ? parse(process.env.SystemRoot ?? 'C:\\Windows').root : '/';
  const application = writable ? paths.applicationCode?.() : undefined;
  return [
    paths.userData(),
    paths.storage(),
    paths.bundled('scopedfs'),
    ...(application ? [application] : []),
    join(paths.temp(), 'nisyro-document-reading'),
    join(paths.home(), 'Library'),
    ...(windows
      ? ['Windows', 'ProgramData'].map((name) => join(system, name))
      : [
          '/dev',
          '/proc',
          '/sys',
          '/run',
          '/etc',
          '/private/etc',
          '/root',
          '/System',
          '/Library',
          '/private/var/db',
          '/var/db',
        ]),
  ].flatMap((path) => {
    try {
      return [path, realpathSync.native(path)];
    } catch {
      return [path];
    }
  });
}

export function externalPathPolicy(writable = false) {
  const windows = process.platform === 'win32';
  const protectedPaths = externalProtectedPaths(writable);
  return (path: string) =>
    path
      .slice(parse(path).root.length)
      .split(windows ? /[\\/]/ : '/')
      .some(
        (name) =>
          sensitiveName.test(name) ||
          (windows && windowsDevice.test(name)) ||
          name === '..' ||
          /[\\:<>|?*"\p{Cc}\p{Cf}]/u.test(name) ||
          (name !== '.' && /[. ]$/.test(name)),
      ) ||
    protectedPaths.some((root) => {
      const key =
        process.platform === 'darwin'
          ? relative(root.toLowerCase(), path.toLowerCase())
          : relative(root, path);
      return key === '' || (!isAbsolute(key) && key !== '..' && !key.startsWith(`..${sep}`));
    });
}
