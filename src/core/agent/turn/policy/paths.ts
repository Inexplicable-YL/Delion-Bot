import path from 'node:path';
import { homedir } from 'node:os';
import { inside } from '../../permissions/paths';
import {
  resolveCanonicalPath,
  resolvePathIdentities,
  unfoldedAbsolutePath,
} from '../../permissions/shell/path-identity';
import type { SessionPolicy } from '../../sandbox/mode';
import type { PathEffect } from './command-surface';
function windowsVariables() {
  const system = process.env.SystemRoot ?? 'C:\\Windows';
  return new Map<string, string>([
    ['windir', system],
    ['systemroot', system],
    ['programfiles', process.env.ProgramFiles ?? 'C:\\Program Files'],
    ['programfiles(x86)', process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)'],
    ['programdata', process.env.ProgramData ?? 'C:\\ProgramData'],
    ['userprofile', homedir()],
    ['appdata', process.env.APPDATA ?? path.win32.join(homedir(), 'AppData', 'Roaming')],
    ['localappdata', process.env.LOCALAPPDATA ?? path.win32.join(homedir(), 'AppData', 'Local')],
  ]);
}
export function windowsTarget(raw: string) {
  const vars = windowsVariables();
  return raw
    .replace(/^(?:Microsoft\.PowerShell\.Core\\)?FileSystem::/i, '')
    .replace(/^\\\\[?.]\\([a-z]:\\)/i, '$1')
    .replace(/^\/(?:mnt\/)?([a-z])\//i, '$1:/')
    .replace(
      /^(?:%([a-z0-9()]+)%|\$env:([a-z0-9]+)|\$\{env:([a-z0-9()]+)\})(?=[\\/]|$)/i,
      (text, a?: string, b?: string, c?: string) =>
        vars.get((a ?? b ?? c ?? '').toLowerCase()) ?? text,
    )
    .replace(
      /^\$pshome(?=[\\/]|$)/i,
      path.win32.join(vars.get('systemroot')!, 'System32', 'WindowsPowerShell', 'v1.0'),
    );
}
function expanded(raw: string) {
  const file = process.platform === 'win32' ? windowsTarget(raw) : raw;
  return file.replace(/^(?:~|\$HOME|\$\{HOME\})(?=[\\/]|$)/, () => homedir());
}
export function systemDestination(location: string) {
  const normalized = location
    .replaceAll('/', '\\')
    .split('\\')
    .map((part) => part.replace(/[ .]+$/, ''))
    .join('\\');
  const vars = windowsVariables();
  return ['systemroot', 'programfiles', 'programfiles(x86)', 'programdata'].some((key) =>
    inside(path.win32, vars.get(key)!, normalized),
  );
}
export function commandLocation(cwd: string, raw: string) {
  const input = expanded(raw);
  if (
    !input ||
    input.includes('\0') ||
    input.length > 8192 ||
    /^[\\/]{2}/.test(input) ||
    /^[a-z]+:\/\//i.test(input)
  )
    return;
  return path.resolve(cwd, input);
}
function keys(locations: readonly string[]) {
  const paths = new Set<string>();
  for (const location of locations) {
    if (!location) continue;
    const absolute = path.resolve(location);
    paths.add(absolute);
    paths.add(resolveCanonicalPath(absolute) ?? absolute);
  }
  return Array.from(paths);
}
export type Violation = 'state' | 'system' | 'root' | 'ambiguous' | 'budget';
export class ProtectedLocations {
  private readonly roots: string[];
  private readonly owned: string[];
  private readonly workspaces: string[];
  constructor(policy: SessionPolicy, roots: readonly string[]) {
    this.roots = keys(roots);
    this.workspaces = keys(policy.directories.map((dir) => dir.host));
    this.owned = this.workspaces.filter((dir) =>
      this.roots.some((root) => inside(path, root, dir) && path.relative(root, dir) !== ''),
    );
  }
  get scope() {
    return [this.roots, this.workspaces];
  }
  permitsSource(location: string) {
    return this.workspaces.some((dir) => inside(path, dir, location)) && !this.state(location);
  }
  private state(location: string) {
    return this.roots.some(
      (root) =>
        inside(path, root, location) &&
        !this.owned.some(
          (dir) =>
            path.relative(root, dir) !== '' &&
            inside(path, root, dir) &&
            inside(path, dir, location),
        ),
    );
  }
  private violation(location: string, action: PathEffect['action']): Violation | undefined {
    if (this.state(location)) return 'state';
    if (process.platform === 'win32' && systemDestination(location)) return 'system';
    if (action === 'delete') {
      if (this.roots.some((root) => inside(path, location, root))) return 'state';
      if (
        this.workspaces.some((dir) => inside(path, location, dir)) ||
        path.relative(location, homedir()) === ''
      )
        return 'root';
    }
  }
  check(effect: PathEffect): { paths: readonly string[]; violation?: Violation } {
    const raw = expanded(effect.path);
    if (process.platform === 'win32' && /^nul:?$/i.test(raw)) return { paths: [] };
    const absolute = commandLocation(effect.cwd, raw);
    if (!absolute) return { paths: [] };
    const paths = resolvePathIdentities(absolute, unfoldedAbsolutePath(raw, effect.cwd, homedir()));
    if (!paths) return { paths: [absolute], violation: 'ambiguous' };
    for (const item of paths) {
      const violation = this.violation(item, effect.action);
      if (violation) return { paths, violation };
    }
    return { paths };
  }
}
