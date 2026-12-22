import fs from 'node:fs';
import path from 'node:path';

const MAX_SYMLINK_HOPS = 40;

const MISSING_ENTRY_CODES = new Set(['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM']);

export function resolveCanonicalPath(filePath: string): string | undefined {
  const absolute = path.resolve(filePath);
  try {
    return fs.realpathSync.native(absolute);
  } catch (error) {
    if (!MISSING_ENTRY_CODES.has(errorCode(error))) return realPathWithoutNative(absolute);
  }
  const parent = path.dirname(absolute);
  if (parent === absolute) return absolute;
  const canonicalParent = resolveCanonicalPath(parent);
  return canonicalParent === undefined
    ? undefined
    : path.join(canonicalParent, path.basename(absolute));
}

function realPathWithoutNative(absolute: string): string | undefined {
  try {
    return fs.realpathSync(absolute);
  } catch {
    return undefined;
  }
}

const SEGMENT_SEPARATOR = process.platform === 'win32' ? /[\\/]/u : /\//u;

export function unfoldedAbsolutePath(
  inputPath: string,
  workingDirectory: string | undefined,
  homeDir: string | undefined,
): string | undefined {
  const raw = inputPath.trim();
  if (!raw.split(SEGMENT_SEPARATOR).includes('..')) return undefined;
  if (raw.startsWith('~/')) return homeDir ? `${homeDir}${raw.slice(1)}` : undefined;
  return path.isAbsolute(raw) ? raw : `${workingDirectory ?? process.cwd()}${path.sep}${raw}`;
}

export function resolvePhysicalPath(unfolded: string): string | undefined {
  const { root } = path.parse(unfolded);
  let current = root;
  for (const segment of unfolded.slice(root.length).split(SEGMENT_SEPARATOR)) {
    if (!segment || segment === '.') continue;
    if (segment !== '..') {
      current = path.join(current, segment);
      continue;
    }
    const real = resolveCanonicalPath(current);
    if (real === undefined) return undefined;
    current = path.dirname(real);
  }
  return resolveCanonicalPath(current);
}

export function resolvePathIdentities(
  resolvedPath: string,
  unfolded?: string,
): readonly string[] | undefined {
  const identities = new Set<string>([resolvedPath]);
  let current = resolvedPath;
  for (let hop = 0; hop < MAX_SYMLINK_HOPS; hop += 1) {
    let target: string;
    try {
      target = fs.readlinkSync(current);
    } catch {
      break;
    }
    current = path.resolve(path.dirname(current), target);
    if (identities.has(current)) break;
    identities.add(current);

    const hopReal = resolveCanonicalPath(current);
    if (hopReal !== undefined) identities.add(hopReal);
  }
  const canonical = resolveCanonicalPath(resolvedPath);
  if (canonical === undefined) return undefined;
  identities.add(canonical);
  if (unfolded !== undefined) {
    const physical = resolvePhysicalPath(unfolded);
    if (physical === undefined) return undefined;
    identities.add(physical);
  }
  return [...identities];
}

export function namesDirectoryEntry(inputPath: string): boolean {
  if (process.platform === 'win32') return false;
  const raw = inputPath.trim();
  if (raw.endsWith('/')) return false;
  const last = raw.split('/').pop();
  return last !== undefined && last !== '' && last !== '.' && last !== '..' && last !== '~';
}

export function resolveEntryLocation(resolvedPath: string): string | undefined {
  const parent = resolveCanonicalPath(path.dirname(resolvedPath));
  return parent === undefined ? undefined : path.join(parent, path.basename(resolvedPath));
}

export function resolvePhysicalEntry(unfolded: string): string | undefined {
  const parent = resolvePhysicalPath(path.dirname(unfolded));
  return parent === undefined ? undefined : path.join(parent, path.basename(unfolded));
}

export function resolveOperationIdentities(
  inputPath: string,
  resolvedPath: string,
  unfolded: string | undefined,
  action: string | undefined,
): readonly string[] | undefined {
  if (action !== 'delete' || !namesDirectoryEntry(inputPath)) {
    return resolvePathIdentities(resolvedPath, unfolded);
  }
  const entry = resolveEntryLocation(resolvedPath);
  if (entry === undefined) return undefined;
  const identities = new Set([resolvedPath, entry]);
  if (unfolded !== undefined) {
    const physical = resolvePhysicalEntry(unfolded);
    if (physical === undefined) return undefined;
    identities.add(physical);
  }
  return [...identities];
}

function errorCode(error: unknown): string {
  return error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
}
