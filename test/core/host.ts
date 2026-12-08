import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function tempRoot(prefix: string): string {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

export function canCreateRestrictedProcess(helper: string): boolean {
  if (process.platform !== 'win32') return false;
  const workspace = mkdtempSync(join(tmpdir(), 'delion-sandbox-probe-'));
  try {
    return (
      spawnSync(
        helper,
        [
          '--confine',
          '--mode',
          'read-only',
          '--workspace',
          workspace,
          '--',
          'cmd.exe',
          '/d',
          '/s',
          '/c',
          'exit 0',
        ],
        { windowsHide: true },
      ).status === 0
    );
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}
