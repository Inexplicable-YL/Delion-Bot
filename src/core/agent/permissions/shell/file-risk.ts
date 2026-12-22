import path from 'node:path';
export const DANGEROUS_FILES: ReadonlySet<string> = new Set([
  '.gitconfig',
  '.gitmodules',
  '.bashrc',
  '.bash_profile',
  '.zshrc',
  '.zprofile',
  '.profile',
  '.ripgreprc',
  '.mcp.json',

  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',

  'credentials',

  '.netrc',
  '.pypirc',
  '.git-credentials',
  '.pgpass',

  '.mysql_history',
  '.psql_history',

  '.bash_history',
  '.zsh_history',

  '.dockercfg',
]);

export const DANGEROUS_DIRECTORIES: ReadonlyArray<string> = [
  '.git',
  '.vscode',
  '.idea',

  '.ssh',
  '.aws',
  '.azure',
  '.gcloud',
  '.kube',
  '.gnupg',
];

export function isDangerousFile(filePath: string): boolean {
  return DANGEROUS_FILES.has(path.basename(filePath).toLowerCase());
}

export function isInDangerousDirectory(filePath: string): boolean {
  return dangerousDirectoryOf(filePath) !== undefined;
}

function dangerousDirectoryOf(filePath: string): string | undefined {
  const segments = lowercaseSegments(path.resolve(filePath));
  return DANGEROUS_DIRECTORIES.find((directory) => containsSegments(segments, directory));
}

function lowercaseSegments(filePath: string): readonly string[] {
  return filePath.toLowerCase().split(path.sep);
}

function containsSegments(segments: readonly string[], directory: string): boolean {
  const parts = directory.split('/');
  return segments.some((_, start) =>
    parts.every((part, offset) => segments[start + offset] === part),
  );
}

export function isSensitiveGitFile(filePath: string): boolean {
  const segments = lowercaseSegments(path.resolve(filePath));
  const gitIndex = segments.lastIndexOf('.git');
  if (gitIndex === -1) return false;

  const relativeParts = segments.slice(gitIndex + 1);
  if (relativeParts.length === 0) return false;

  const basename = relativeParts[relativeParts.length - 1];
  if (basename !== 'config' && basename !== 'credentials') return false;

  if (relativeParts.length === 1) return true;

  return relativeParts[0] === 'modules';
}

const CREDENTIAL_EXTENSIONS: ReadonlySet<string> = new Set(['.p12', '.pfx', '.keystore', '.jks']);

const PRIVATE_KEY_INDICATORS: ReadonlyArray<string> = ['private', 'priv', 'key'];

const KEY_EXTENSION_PRIVATE_INDICATORS: ReadonlyArray<string> = [
  'private',
  'priv',
  'secret',
  'credential',
  'creds',
  'server',
  'client',
  'identity',
  'ssh',
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
];

export function isCredentialFile(filePath: string): boolean {
  if (isPublicKeyFile(filePath)) return false;

  const basename = path.basename(filePath).toLowerCase();
  const ext = path.extname(basename);

  if (CREDENTIAL_EXTENSIONS.has(ext)) {
    return true;
  }

  if (ext === '.key') {
    const nameWithoutExt = basename.slice(0, -ext.length);
    return KEY_EXTENSION_PRIVATE_INDICATORS.some((kw) => nameWithoutExt.includes(kw));
  }

  if (ext === '.pem') {
    const nameWithoutExt = basename.slice(0, -ext.length);
    return PRIVATE_KEY_INDICATORS.some((kw) => nameWithoutExt.includes(kw));
  }

  return false;
}

export function isPublicKeyFile(filePath: string): boolean {
  const resolved = path.resolve(filePath);
  const segments = resolved.split(path.sep);
  const basename = path.basename(filePath).toLowerCase();
  return segments.includes('.ssh') && /^id_[a-z0-9_-]+\.pub$/i.test(basename);
}

export const TEMPLATE_SUFFIXES: readonly string[] = ['example', 'sample', 'template'];

export function isEnvFile(filePath: string): boolean {
  const basename = path.basename(filePath);

  if (!basename.startsWith('.env')) return false;

  if (basename === '.env') return true;

  if (!basename.startsWith('.env.')) return false;

  const suffix = basename.slice(5).toLowerCase();
  if (TEMPLATE_SUFFIXES.includes(suffix)) return false;

  return true;
}

export function isSystemSensitivePath(resolvedPath: string): boolean {
  const normalized = resolvedPath.toLowerCase();
  const { platform } = process;

  if (platform === 'darwin') {
    if (normalized.includes('/library/keychains/')) return true;
    if (normalized.endsWith('/library/keychains/system.keychain')) return true;
    if (normalized.startsWith('/var/db/dslocal/')) return true;
  }

  if (platform !== 'win32') {
    const UNIX_SENSITIVE = ['/etc/shadow', '/etc/gshadow', '/etc/sudoers', '/etc/master.passwd'];
    if (UNIX_SENSITIVE.includes(normalized)) return true;
    if (normalized.startsWith('/etc/sudoers.d/')) return true;
  }

  if (platform === 'win32') {
    if (/windows[\\/]system32[\\/]config[\\/](sam|security|system)/i.test(resolvedPath)) {
      return true;
    }

    if (/windows[\\/]ntds[\\/]ntds\.dit/i.test(resolvedPath)) {
      return true;
    }
  }

  return false;
}
