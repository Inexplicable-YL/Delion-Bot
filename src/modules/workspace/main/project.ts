import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { remoteById } from '../../remotes';
import { workspaceEntryIdSchema } from '../contract';
import { hostPorts } from '../../../core/ports';
import { projectDirectory } from './entries';
import { remoteProjectOf } from './remote-projects';

const remoteSshHint =
  '远端项目还需在 VS Code 中安装 Remote - SSH 扩展，并把该主机配置进 ssh config。';

export async function openProjectDirectory(id: unknown, target: unknown): Promise<void> {
  const action = z.enum(['vscode', 'explorer']).parse(target);
  const root = remoteProjectOf(workspaceEntryIdSchema.parse(id));
  if (root) {
    if (action !== 'vscode') throw new Error('远程项目没有本地目录');
    return openInVsCode(root.path, `ssh-remote+${remoteById(root.remoteId).host}`);
  }
  const path = projectDirectory(id);
  if (action === 'vscode') return openInVsCode(path);
  await hostPorts()
    .desktop.open(path)
    .catch((error: Error) => {
      throw new Error(`无法打开项目目录：${error.message}`);
    });
}
async function findVsCode(): Promise<string | undefined> {
  const windows = process.platform === 'win32';
  const commands = await new Promise<string[]>((resolve) => {
    execFile(
      windows ? 'where' : '/usr/bin/which',
      ['code'],
      { windowsHide: true },
      (error, stdout) =>
        resolve(
          error
            ? []
            : stdout
                .split(/\r?\n/)
                .map((line) => line.trim())
                .filter(Boolean),
        ),
    );
  });
  const candidates = windows
    ? [
        ...commands.map((cli) => join(dirname(cli), '..', 'Code.exe')),
        ...[
          process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs'),
          process.env.ProgramFiles,
          process.env['ProgramFiles(x86)'],
        ].flatMap((directory) =>
          directory ? [join(directory, 'Microsoft VS Code', 'Code.exe')] : [],
        ),
      ]
    : [
        ...commands,
        ...['/Applications', join(hostPorts().paths.home(), 'Applications')].map((directory) =>
          join(directory, 'Visual Studio Code.app', 'Contents', 'Resources', 'app', 'bin', 'code'),
        ),
      ];
  return candidates.find((candidate) => existsSync(candidate));
}

export async function hasVsCode(): Promise<boolean> {
  return (await findVsCode()) !== undefined;
}

export async function openInVsCode(
  path: string,
  remoteAuthority: string | null = null,
): Promise<void> {
  const executable = await findVsCode();
  if (!executable)
    throw new Error(
      remoteAuthority
        ? `未找到 VS Code 程序。${remoteSshHint}`
        : '未找到 VS Code 程序，可在文件夹中显示后手动打开。',
    );
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      executable,
      remoteAuthority ? ['--remote', remoteAuthority, path] : [path],
      {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      },
    );
    child.once('error', (error) => reject(new Error(`启动 VS Code 失败：${error.message}`)));
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}
