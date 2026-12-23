import { access, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { delimiter, join, isAbsolute, resolve, basename } from 'node:path';
import { hostPorts } from '../../ports';
import type { HookRule } from '../../protocol/hook-preferences';
import type { FileHook } from './config';
import { hookLocation } from './config-file';

const preservedKeys = [
  'PATH',
  'HOME',
  'USERPROFILE',
  'SystemRoot',
  'SystemDrive',
  'TEMP',
  'TMP',
  'TMPDIR',
  'LANG',
  'LC_ALL',
  'PATHEXT',
  'ComSpec',
  'HOMEDRIVE',
  'HOMEPATH',
  'LOCALAPPDATA',
  'APPDATA',
];

function environment(rule: HookRule | FileHook, cwd: string) {
  const owner =
    'origin' in rule
      ? { directory: rule.directoryPath, data: rule.dataPath }
      : hookLocation(rule.projectId ?? null, cwd);
  const env: NodeJS.ProcessEnv = {
    NISYRO_HOOK_EVENT: rule.event,
    NISYRO_HOOK_ID: rule.id,
    NISYRO_HOOKS_DIR: owner.directory,
    NISYRO_HOOKS_DATA: owner.data,
    NISYRO_PROJECT_DIR: cwd,
    MINIMAX_HOOKS_DIR: owner.directory,
    MINIMAX_HOOKS_DATA: owner.data,
    MINIMAX_PROJECT_DIR: cwd,
    CLAUDE_PROJECT_DIR: cwd,
    CODEX_PROJECT_DIR: cwd,
  };
  for (const key of preservedKeys) if (process.env[key]) env[key] = process.env[key];
  return env;
}

interface Invocation {
  file: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  kind: 'exec' | 'bash' | 'sh' | 'powershell';
}

const substitutions =
  /\$\{((?:MINIMAX|NISYRO|CLAUDE|CODEX)_(?:HOOKS_DIR|HOOKS_DATA|PROJECT_DIR))\}/g;

async function executable(path: string) {
  try {
    await access(path, constants.X_OK);
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function search(name: string, env: NodeJS.ProcessEnv) {
  const directories = (env.PATH ?? '')
    .split(delimiter)
    .map((entry) => entry.trim().replace(/^"|"$/g, ''))
    .filter(isAbsolute);
  const candidates =
    process.platform === 'win32' && !name.toLowerCase().endsWith('.exe')
      ? [name + '.exe', name]
      : [name];
  for (const dir of directories) {
    for (const candidate of candidates) {
      const path = join(dir, candidate);
      if (await executable(path)) return path;
    }
  }
}

async function program(file: string, cwd: string, env: NodeJS.ProcessEnv) {
  if (file.includes('\0')) throw new Error('HOOK_INVALID_EXECUTABLE');
  if (
    isAbsolute(file) ||
    file.includes('/') ||
    (process.platform === 'win32' && file.includes('\\'))
  ) {
    const resolved = resolve(cwd, file);
    if (await executable(resolved)) return resolved;
    if (process.platform === 'win32' && (await executable(resolved + '.exe')))
      return resolved + '.exe';
    throw new Error('ENOENT');
  }
  const located = await search(file, env);
  if (!located) throw new Error('ENOENT');
  return located;
}

async function powershell(env: NodeJS.ProcessEnv) {
  const pwsh = await search('pwsh', env);
  if (pwsh) return pwsh;
  if (process.platform === 'win32') {
    const system = env.SystemRoot;
    if (system) {
      const path = join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      if (await executable(path)) return path;
    }
    const legacy = await search('powershell', env);
    if (legacy) return legacy;
  }
  throw new Error('HOOK_POWERSHELL_UNAVAILABLE');
}

function powershellArgs(value: string) {
  const script = value.replace(substitutions, (_match, key: string) => '$env:' + key);
  const lines = [
    '[Console]::InputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
    '$OutputEncoding = [Console]::OutputEncoding',
    '$global:LASTEXITCODE = 0',
    script,
    'if (-not $?) { if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE } else { exit 1 } }',
  ];
  return ['-NoProfile', '-NonInteractive', '-Command', lines.join('\n')];
}

function bash(required: boolean) {
  try {
    return hostPorts().paths.bash();
  } catch {
    if (required) throw new Error('HOOK_BASH_UNAVAILABLE');
  }
}

function unixArguments(rule: HookRule, env: NodeJS.ProcessEnv) {
  if (process.platform === 'win32') {
    for (const [name, value] of Object.entries(env)) {
      if (value && /^(NISYRO|MINIMAX|CLAUDE|CODEX)_(HOOKS_DIR|HOOKS_DATA|PROJECT_DIR)$/.test(name))
        env[name] = value.replaceAll('\\', '/');
    }
  }
  return ['-c', rule.value];
}

export async function prepareInvocation(
  rule: HookRule | FileHook,
  cwd: string,
  effort?: string,
): Promise<Invocation> {
  const env = environment(rule, cwd);
  if (effort) {
    env.NISYRO_EFFORT = effort;
    if (rule.format === 'claude') env.CLAUDE_EFFORT = effort;
  }
  if (rule.shell === 'exec') {
    const expand = (value: string) =>
      value.replace(substitutions, (original, key: string) => env[key] ?? original);
    const file = await program(expand(rule.value), cwd, env);
    const args = rule.args.map(expand);
    if (args.some((arg) => arg.includes('\0'))) throw new Error('HOOK_INVALID_ARGUMENT');
    return { file, args, env, kind: 'exec' };
  }
  if (
    rule.shell === 'bash' ||
    (rule.shell === 'native' && rule.format === 'claude' && process.platform === 'win32')
  ) {
    const file = bash(rule.shell === 'bash');
    if (file) return { file, args: unixArguments(rule, env), env, kind: 'bash' };
  }
  if (rule.shell === 'powershell' || process.platform === 'win32')
    return {
      file: await powershell(env),
      args: powershellArgs(rule.value),
      env,
      kind: 'powershell',
    };
  return { file: '/bin/sh', args: unixArguments(rule, env), env, kind: 'sh' };
}

export async function inspectInvocation(rule: HookRule, cwd: string) {
  const { file, kind, args } = await prepareInvocation(rule, cwd);
  return {
    executable: basename(file),
    path: file,
    kind,
    arguments: kind === 'exec' ? args : undefined,
  };
}
