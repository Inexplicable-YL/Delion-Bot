import { posix, win32 } from 'node:path';
import type { SessionPolicy } from '../sandbox/mode';
import type { Shell } from '../sandbox/command-names';
import type { PathCapabilityIntent } from './shell/path-intents';

export function outsideWrite(policy: SessionPolicy, shell: Shell, intent: PathCapabilityIntent) {
  if (intent.action !== 'write' || intent.pathSyntax?.dynamic) return;
  const target = intent.path;
  if (!target || /[$%!*?~{}[\]<>|\r\n]/.test(target)) return;
  if (/^(?:[\\/]{2}|[A-Za-z]{2,}:)/.test(target)) return;
  const windows = shell !== 'bash' && !policy.directories[0]?.remote;
  const api = windows ? win32 : posix;
  if (windows && !win32.isAbsolute(policy.cwd)) return;
  if (!windows && !posix.isAbsolute(policy.cwd)) return;
  if (windows && /^\/[^/]/.test(target)) return;
  if (!api.isAbsolute(target) && !/^\.\.[\\/]/.test(target)) return;
  if (windows && /^(?:[a-z]:)?[\\/]?$|^(?:nul|con|aux|prn)$/i.test(target)) return;
  if (!windows && (target === '/tmp' || target.startsWith('/tmp/'))) return;
  const absolute = api.resolve(policy.cwd, target);
  for (const root of policy.writableRoots) {
    const relative = api.relative(root, absolute);
    if (relative !== '..' && !relative.startsWith('..' + api.sep) && !api.isAbsolute(relative))
      return;
  }
  return absolute;
}

export function deletesRoot(target: string, policy: SessionPolicy, shell: Shell) {
  if (
    /^(?:(?:[a-z]:)?[\\/]+|~|\$HOME|\$\{HOME\}|%USERPROFILE%|\$env:USERPROFILE|\.)[\\/]*\*?$/i.test(
      target,
    )
  )
    return true;
  if (target.startsWith('-')) return false;
  const api = shell === 'bash' ? posix : win32;
  const absolute = api.resolve(policy.cwd, target.replace(/[\\/]\*$/, ''));
  if (api.parse(absolute).root === absolute) return true;
  return policy.directories.some(({ host }) => api.relative(host, absolute) === '');
}
