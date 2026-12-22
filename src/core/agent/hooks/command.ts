import { spawn } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';
import { hostPorts } from '../../ports';
import type { HookRule } from '../../protocol/hook-preferences';
import { stopCommand } from '../sandbox/stop-command';

function invocation(rule: HookRule) {
  if (rule.shell === 'exec') return [rule.value, ...rule.args] as const;
  if (rule.shell === 'powershell' || (rule.shell === 'native' && process.platform === 'win32'))
    return [
      process.platform === 'win32' ? 'powershell.exe' : 'pwsh',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      rule.value,
    ] as const;
  return [rule.shell === 'bash' ? hostPorts().paths.bash() : '/bin/sh', '-c', rule.value] as const;
}

export async function executeHook(
  rule: HookRule,
  cwd: string,
  input: string,
  signal?: AbortSignal,
) {
  const [file, ...args] = invocation(rule);
  const env: NodeJS.ProcessEnv = { NISYRO_HOOK_EVENT: rule.event, NISYRO_HOOK_ID: rule.id };
  for (const key of [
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
  ])
    if (process.env[key]) env[key] = process.env[key];
  signal?.throwIfAborted();
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(file, args, {
      env,
      cwd,
      detached: process.platform !== 'win32',
      windowsHide: true,
    });
    const timer = setTimeout(() => stop(new Error('HOOK_TIMEOUT')), rule.timeout * 1000);
    const abort = () => stop(new Error('HOOK_CANCELLED'));
    signal?.addEventListener('abort', abort, { once: true });
    let stdout = '';
    let stderr = '';
    let failure: Error | undefined;
    function stop(error: Error) {
      if (failure) return;
      failure = error;
      stopCommand(child);
      child.stdout.destroy();
      child.stderr.destroy();
      child.stdin.destroy();
    }
    child.stdout.setEncoding('utf8').on('data', (text: string) => {
      stdout += text;
      if (stdout.length > 65536) stop(new Error('HOOK_OUTPUT_LIMIT'));
    });
    child.stderr.setEncoding('utf8').on('data', (text: string) => {
      stderr += text;
      if (stderr.length > 65536) stop(new Error('HOOK_OUTPUT_LIMIT'));
    });
    child.once('error', (error: NodeJS.ErrnoException) => {
      failure ??= new Error(error.code ?? 'HOOK_PROCESS_ERROR');
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (failure) reject(failure);
      else
        resolve({
          code: code ?? -1,
          stdout: stripVTControlCharacters(stdout).trim(),
          stderr: stripVTControlCharacters(stderr).trim(),
        });
    });
    child.stdin.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EPIPE') stop(error);
    });
    child.stdin.end(input + '\n');
  });
}
