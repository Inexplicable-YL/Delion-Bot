import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { confine } from '../../../../src/core/agent/sandbox/confine';
import '../../host-mock';

const helper = resolve('.build', 'scopedfs', 'scopedfs.exe');

function sandboxUsable(): boolean {
  if (process.platform !== 'win32' || !existsSync(helper)) return false;
  const probe = mkdtempSync(join(tmpdir(), 'delion-confine-probe-'));
  try {
    return (
      spawnSync(
        helper,
        [
          '--confine',
          '--mode',
          'read-only',
          '--workspace',
          probe,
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
    rmSync(probe, { recursive: true, force: true });
  }
}

describe.skipIf(!sandboxUsable())('Windows 内核策略沙箱（需要可创建受限进程的账户）', () => {
  const root = mkdtempSync(join(tmpdir(), 'delion-confine-workspace-'));
  const outside = mkdtempSync(join(tmpdir(), 'delion-confine-outside-'));

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  const run = async (command: string, mode: 'read-only' | 'workspace-write') => {
    const confined = await confine(['cmd.exe', '/d', '/s', '/c', command], {
      mode,
      cwd: root,
      writableRoots: [root],
    });
    try {
      return spawnSync(confined.argv[0]!, confined.argv.slice(1), {
        cwd: root,
        encoding: 'utf8',
        windowsHide: true,
      });
    } finally {
      confined.cleanup?.();
    }
  };

  it('隐藏窗口启动时可以执行 Node 和加密运行时', async () => {
    const result = await run(
      `"${process.execPath}" -e "require('node:crypto').randomBytes(16);process.stdout.write('ready')"`,
      'workspace-write',
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe('ready');
  });

  it('工作区内写入成功，工作区外写入被拒绝', async () => {
    const inside = await run('echo inside> inside.txt', 'workspace-write');
    expect(inside.status, inside.stderr).toBe(0);
    expect(existsSync(join(root, 'inside.txt'))).toBe(true);
    const denied = await run(`echo outside> "${join(outside, 'blocked.txt')}"`, 'workspace-write');
    expect(denied.status).not.toBe(0);
    expect(existsSync(join(outside, 'blocked.txt'))).toBe(false);
  });

  it('只读模式拒绝工作区写入，但允许读取', async () => {
    const denied = await run('echo denied> denied.txt', 'read-only');
    expect(denied.status).not.toBe(0);
    expect(existsSync(join(root, 'denied.txt'))).toBe(false);
    const read = await run('type inside.txt', 'read-only');
    expect(read.status, read.stderr).toBe(0);
  });
});
