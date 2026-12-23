import { posix, win32 } from 'node:path';
import { matchHardBlockedFsRead } from './shell/dangerous-patterns';
import {
  isCredentialFile,
  isEnvFile,
  isDangerousFile,
  isInDangerousDirectory,
  isSensitiveGitFile,
  isSystemSensitivePath,
} from './shell/file-risk';
import {
  resolveCanonicalPath,
  resolveOperationIdentities,
  unfoldedAbsolutePath,
} from './shell/path-identity';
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
    privilegedPath(normalized, false) ||
    Boolean(matchHardBlockedFsRead(normalized))
  );
}

export function sensitiveWrite(path: string) {
  return sensitivePath(path) || isInDangerousDirectory(path) || privilegedPath(path, true);
}

export type PathRisk = 'sensitive' | 'outside' | 'ambiguous';

export interface Capability {
  risk?: PathRisk;
  absolute?: string;
  writable: boolean;
  escapes: boolean;
  root: boolean;
}

const toolSettings = new Set([
  '.gitmodules',
  '.gitattributes',
  '.gitconfig',
  '.lfsconfig',
  '.mailmap',
  '.npmrc',
  '.yarnrc',
  '.yarnrc.yml',
  '.pnpmfile.cjs',
  'pnpmfile.cjs',
  '.pnp.cjs',
  '.pnp.loader.mjs',
  '.pythonrc.py',
  'sitecustomize.py',
  'usercustomize.py',
  '.envrc',
  '.dir-locals.el',
  '.exrc',
  '.vimrc',
  '.zlogin',
  '.zshenv',
  '.bash_login',
  '.bash_logout',
  '.inputrc',
  'microsoft.powershell_profile.ps1',
  'profile.ps1',
  '.editorconfig.local',
  'desktop.ini',
  'autorun.inf',
]);

const automationDirectories = [
  '.github/workflows',
  '.github/actions',
  '.circleci',
  '.buildkite',
  '.husky',
  '.githooks',
  '.devcontainer',
  '.vscode',
  '.idea',
  '.cargo/config',
  '.cargo/config.toml',
  '.mvn/extensions.xml',
  '.mvn/jvm.config',
  '.mvn/wrapper',
  'gradle/wrapper',
  '.yarn/plugins',
  '.yarn/releases',
  '.agents/skills',
  '.codex',
  '.claude',
  '.cursor/rules',
  '.local/share/applications',
  'library/launchagents',
  'start menu/programs/startup',
];

const accountDirectories = new Set([
  '.op',
  '.password-store',
  '.terraform.d',
  '.pulumi',
  '.sops',
  '.cert',
  '.pki',
  '.gcloud',
  '.oci',
  '.docker',
  '.aws',
  '.azure',
  '.kube',
  '.gnupg',
  '.ssh',
  '.mozilla',
  'keychains',
  'login data',
  'local state',
  'cookies.sqlite',
  'logins.json',
  'key4.db',
  'key3.db',
  'secrets.json',
  'credentials.json',
  'application_default_credentials.json',
  'auth.json',
  '.authinfo',
  '.rclone.conf',
  'kubeconfig',
  '.npm-token',
  '.gitcookies',
  '.git-credentials',
  '.terraformrc',
  '.vault-token',
  '.bash_sessions',
  'consolehost_history.txt',
  'known_hosts',
  'authorized_keys',
  'authorized_keys2',
]);

function privilegedPath(location: string, write: boolean) {
  const normalized = location.replaceAll('\\', '/').toLowerCase();
  const segments = normalized.split('/');
  if (
    segments.some(
      (part) =>
        accountDirectories.has(part) ||
        /\.(?:keychain(?:-db)?|tfstate(?:\.backup)?|ovpn|rdp|ppk)$/.test(part),
    )
  )
    return true;
  const surrounded = '/' + normalized + '/';
  if (surrounded.includes('/.local/share/keyrings/') || surrounded.includes('/.gem/credentials/'))
    return true;
  if (!write) return false;
  if (segments.some((part) => toolSettings.has(part))) return true;
  return automationDirectories.some((directory) => surrounded.includes('/' + directory + '/'));
}

export function permissionPathApi(policy: SessionPolicy) {
  if (policy.directories[0]?.remote) return posix;
  if (/^[a-z]:[\\/]/i.test(policy.cwd)) return win32;
  return policy.cwd.startsWith('/') ? posix : process.platform === 'win32' ? win32 : posix;
}

export function inside(api: typeof posix, root: string, path: string) {
  const relative = api.relative(root, path);
  return relative !== '..' && !relative.startsWith('..' + api.sep) && !api.isAbsolute(relative);
}

function windowsAmbiguity(target: string) {
  if (/^(?:[a-z]:[^\\/]|[a-z]:$|[\\/]{2}|[\\/]\?\?|[^\\/:]{2,}:)/i.test(target)) return true;
  const parts = target.replace(/^[a-z]:/i, '').split(/[\\/]/);
  return parts.some((part) => {
    if (!part || part === '.' || part === '..') return false;
    return windowsDevice.test(part) || /[:<>"|]|[ .]$|~\d+(?:\.|$)/.test(part);
  });
}

function absoluteTarget(target: string, policy: SessionPolicy) {
  const api = permissionPathApi(policy);
  if (api === win32 && /^\/[a-z]\//i.test(target))
    return win32.resolve(target[1] + ':' + target.slice(2));
  return api.resolve(policy.cwd, target);
}

export function pathCapability(
  { path: value, action, pathSyntax }: PathCapabilityIntent,
  policy: SessionPolicy,
): Capability {
  const api = permissionPathApi(policy);
  const remote = Boolean(policy.directories[0]?.remote);
  const windows = api === win32;
  const writes = action === 'write' || action === 'delete';
  const target = value.trim();
  const unknown: Capability = { risk: 'ambiguous', writable: false, escapes: false, root: false };
  if (!target || target !== value || /[\p{Cc}\p{Cf}]/u.test(target)) return unknown;
  if (!windows && /^\/dev\/(?:null|stdout|stderr)$/.test(target))
    return { root: false, writable: true, escapes: false };
  if (windows && /^nul:?$/i.test(target) && action !== 'delete')
    return { root: false, writable: true, escapes: false };
  if (
    pathSyntax?.dynamic ||
    pathSyntax?.glob ||
    pathSyntax?.expandHome ||
    /^(?:[\\/]{2}|~)|[\x60$?*\x5b\x5d{}]|%[^%]+%/.test(target) ||
    (windows && windowsAmbiguity(target))
  ) {
    const sensitive =
      sensitivePath(target) ||
      privilegedPath(target, writes) ||
      (windows && /:(?![\\/])/.test(target));
    return sensitive ? { ...unknown, risk: 'sensitive' } : unknown;
  }
  const absolute = absoluteTarget(target, policy);
  const local = !remote && windows === (process.platform === 'win32');
  const candidates = local
    ? resolveOperationIdentities(
        target,
        absolute,
        unfoldedAbsolutePath(target, policy.cwd, undefined),
        action,
      )
    : [absolute];
  if (!candidates?.length) return unknown;
  const shortRoot = /~\d+(?:\.[^\\/]*)?(?:[\\/]|$)/;
  const roots = policy.directories.flatMap(({ host, alias }) => (alias ? [host, alias] : [host]));
  const writableRoots = [...policy.writableRoots];
  if (windows && local) {
    for (const { host } of policy.directories) {
      if (!shortRoot.test(host)) continue;
      const expanded = resolveCanonicalPath(host);
      if (!expanded || expanded === host) continue;
      roots.push(expanded);
      if (policy.writableRoots.some((root) => api.relative(root, host) === ''))
        writableRoots.push(expanded);
    }
  }
  const capability: Capability = { absolute, writable: true, escapes: false, root: false };
  const regulated = policy.protectedRoots ?? [];
  for (const location of candidates) {
    const owner = roots.find((root) => inside(api, root, location));
    const relative = owner === undefined ? location : api.relative(owner, location);
    const sensitive = writes ? sensitiveWrite(relative) : sensitivePath(relative);
    const protectedLocation = !owner && regulated.some((root) => inside(api, root, location));
    if (sensitive || protectedLocation) capability.risk = 'sensitive';
    if (!owner) capability.risk ??= 'outside';
    if (location === api.parse(location).root || roots.some((root) => inside(api, location, root)))
      capability.root = true;
    if (!writes) continue;
    const writable = writableRoots.some((root) => inside(api, root, location));
    if (!writable) {
      capability.writable = false;
      capability.risk ??= 'outside';
      if (!owner && !(api === posix && inside(api, '/tmp', location))) capability.escapes = true;
    }
  }
  if (candidates.length > 1 && capability.escapes) capability.absolute = undefined;
  if (remote && target.split('/').includes('..') && !target.startsWith('../'))
    capability.risk ??= 'ambiguous';
  return capability;
}

export function pathRisk(intent: PathCapabilityIntent, policy: SessionPolicy) {
  return pathCapability(intent, policy).risk;
}
