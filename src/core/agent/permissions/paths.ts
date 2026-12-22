import path from 'node:path';
import { matchHardBlockedFsRead } from './shell/dangerous-patterns';
import {
  isCredentialFile,
  isEnvFile,
  isDangerousFile,
  isInDangerousDirectory,
  isSensitiveGitFile,
  isSystemSensitivePath,
} from './shell/file-risk';
import { resolveOperationIdentities, unfoldedAbsolutePath } from './shell/path-identity';
import type { PathCapabilityIntent } from './shell/path-intents';
import type { SessionPolicy } from '../sandbox/mode';

export const windowsDevice = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
export const sensitiveName =
  /^(?:\.git|git~\d+|\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker|\.config|\.netrc|\.npmrc|\.pypirc|\.git-credentials|\.password-store|\.vault-token|\.env(?:\..*)?|\.nisyro|appdata|\$recycle\.bin|system volume information|ntuser\.dat(?:[.{].*)?|nisyro-command[-.].*|.*\.(?:key|pem|pfx|p12|kdbx))$/i;

export function sensitivePath(value: string) {
  const normalized = value.replaceAll('\\', '/');
  return (
    normalized.split(/[/:]/).some((part) => sensitiveName.test(part)) ||
    isDangerousFile(normalized) ||
    isEnvFile(normalized) ||
    isCredentialFile(normalized) ||
    isSensitiveGitFile(normalized) ||
    isSystemSensitivePath(normalized) ||
    Boolean(matchHardBlockedFsRead(normalized))
  );
}

export function sensitiveWrite(path: string) {
  return sensitivePath(path) || isInDangerousDirectory(path);
}

export function pathRisk({ path: value, action }: PathCapabilityIntent, policy: SessionPolicy) {
  const remote = Boolean(policy.directories[0]?.remote);
  const api = remote ? path.posix : path;
  const target = value.trim();
  if (/^(?:\\\\|\/\/|~|\$|%[^%]+%)/.test(target))
    return sensitivePath(target) ? 'sensitive' : 'outside';
  if (target === '/dev/null' || target === '/dev/stdout' || target === '/dev/stderr') return;
  const absolute = api.resolve(policy.cwd, target);
  const identities = remote
    ? [absolute]
    : resolveOperationIdentities(
        target,
        absolute,
        unfoldedAbsolutePath(target, policy.cwd, undefined),
        action,
      );
  if (!identities) return 'outside';
  let outside = false;
  for (const identity of identities) {
    const relative = policy.directories
      .map(({ host }) => api.relative(host, identity))
      .find(
        (candidate) =>
          candidate !== '..' && !candidate.startsWith('..' + api.sep) && !api.isAbsolute(candidate),
      );
    const location = relative ?? identity;
    if (action === 'read' ? sensitivePath(location) : sensitiveWrite(location)) return 'sensitive';
    outside ||= relative === undefined;
  }
  if (outside) return 'outside';
}
