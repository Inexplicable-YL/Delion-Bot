import { chmodSync, lstatSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const DIAGNOSTICS_DIRECTORY = 'diagnostics';

export interface DiagnosticsPaths {
  root: string;
  log: string;
  crashes: string;
  bundles: string;
  backups: string;
  marker: string;
}

export function diagnosticsPaths(userData: string): DiagnosticsPaths {
  const root = join(userData, DIAGNOSTICS_DIRECTORY);
  return {
    root,
    log: join(root, 'log'),
    crashes: join(root, 'crashes'),
    bundles: join(root, 'bundles'),
    backups: join(root, 'session-backups'),
    marker: join(root, 'run.json'),
  };
}

export function ensurePrivateDirectory(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const info = lstatSync(path);
  if (!info.isDirectory()) throw new Error('Diagnostics directory is not a directory.');
  if (process.platform !== 'win32' && (info.mode & 0o077) !== 0) chmodSync(path, 0o700);
}

export interface StoredFile {
  name: string;
  path: string;
  bytes: number;
  modifiedAt: number;
}

export function storedFiles(directory: string, accepts: (name: string) => boolean): StoredFile[] {
  let names: string[];
  try {
    names = readdirSync(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  return names
    .filter(accepts)
    .sort()
    .flatMap((name) => {
      const path = join(directory, name);
      const info = lstatSync(path, { throwIfNoEntry: false });
      return info?.isFile() ? [{ name, path, bytes: info.size, modifiedAt: info.mtimeMs }] : [];
    });
}

export function fileSize(path: string): number {
  return statSync(path, { throwIfNoEntry: false })?.size ?? 0;
}
