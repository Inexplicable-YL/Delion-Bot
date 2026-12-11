import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { remoteById } from '../../remotes';
import {
  workspaceEntryIdSchema,
  type ProjectBranchKind,
  type ProjectOpenTarget,
} from '../contract';
import { hostPorts } from '../../../core/ports';
import { errorMessage } from '../../../core/protocol/contract';
import { projectDirectory } from './entries';
import { remoteProjectOf } from '../../remotes';

const remoteSshHint =
  '远端项目还需在 VS Code 中安装 Remote - SSH 扩展，并把该主机配置进 ssh config。';

export async function openProjectDirectory(id: string, target: ProjectOpenTarget): Promise<void> {
  const root = remoteProjectOf(workspaceEntryIdSchema.parse(id));
  if (root) {
    if (target !== 'vscode') throw new Error('远程项目没有本地目录');
    return openInVsCode(root.path, `ssh-remote+${remoteById(root.remoteId).host}`);
  }
  const path = projectDirectory(id);
  if (target === 'vscode') return openInVsCode(path);
  if (target === 'git-bash') {
    const executable = [
      process.env.ProgramFiles,
      process.env['ProgramFiles(x86)'],
      process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs'),
    ]
      .flatMap((directory) => (directory ? [join(directory, 'Git', 'git-bash.exe')] : []))
      .find((candidate) => existsSync(candidate));
    if (!executable) throw new Error('未找到 Git Bash，请安装 Git for Windows');
    return launchProjectApp('Git Bash', executable, [`--cd=${path}`]);
  }
  if (target === 'github-desktop') {
    const candidates =
      process.platform === 'win32'
        ? [
            process.env.LOCALAPPDATA &&
              join(process.env.LOCALAPPDATA, 'GitHubDesktop', 'GitHubDesktop.exe'),
          ]
        : ['/Applications', join(hostPorts().paths.home(), 'Applications')].map((directory) =>
            join(directory, 'GitHub Desktop.app', 'Contents', 'MacOS', 'GitHub Desktop'),
          );
    const executable = candidates.find((candidate) => candidate && existsSync(candidate));
    if (!executable) throw new Error('未找到 GitHub Desktop');
    return launchProjectApp('GitHub Desktop', executable, [`--cli-open=${path}`]);
  }
  await hostPorts()
    .desktop.open(path)
    .catch((error: unknown) => {
      throw new Error(`无法打开项目目录：${errorMessage(error)}`);
    });
}
function gitOutput(directory: string, args: string[], timeout: number): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('git', args, { cwd: directory, timeout, windowsHide: true }, (error, stdout) =>
      resolve(error ? null : stdout),
    );
  });
}

export async function projectBranch(id: unknown): Promise<string | null> {
  if (remoteProjectOf(workspaceEntryIdSchema.parse(id))) return null;
  const ref = await gitOutput(projectDirectory(id), ['symbolic-ref', 'HEAD'], 3000);
  return ref?.trim().match(/^refs\/heads\/(.+)$/)?.[1] ?? null;
}

export async function projectBranches(id: unknown) {
  const branches: Record<ProjectBranchKind, string[]> = { local: [], remote: [] };
  if (remoteProjectOf(workspaceEntryIdSchema.parse(id))) return branches;
  const output = await gitOutput(
    projectDirectory(id),
    [
      'for-each-ref',
      '--format=%(refname:lstrip=1)%09%(symref)',
      '--sort=refname',
      'refs/heads/',
      'refs/remotes/',
    ],
    3000,
  );
  for (const line of output?.trim().split(/\r?\n/) ?? []) {
    const [ref, target] = line.split('\t');
    if (target) continue;
    if (ref?.startsWith('heads/')) branches.local.push(ref.slice('heads/'.length));
    if (ref?.startsWith('remotes/')) branches.remote.push(ref.slice('remotes/'.length));
  }
  return branches;
}

export async function switchProjectBranch(
  id: unknown,
  branch: unknown,
  kind: ProjectBranchKind,
): Promise<void> {
  const name = z.string().min(1).parse(branch);
  if (remoteProjectOf(workspaceEntryIdSchema.parse(id)))
    throw new Error('远程项目的分支需要在远端切换');
  const directory = projectDirectory(id);
  const ref = kind === 'local' ? `refs/heads/${name}` : `refs/remotes/${name}`;
  if (
    name.startsWith('-') ||
    (await gitOutput(directory, ['show-ref', '--verify', '--quiet', ref], 3000)) === null
  )
    throw new Error(kind === 'local' ? '请选择已有的本地分支' : '请选择已有的远程分支');
  let args = ['switch', '--no-guess', '--', name];
  if (kind === 'remote') {
    const localName = name.slice(name.indexOf('/') + 1);
    const upstream = await gitOutput(
      directory,
      ['for-each-ref', '--format=%(refname)%09%(upstream)', `refs/heads/${localName}`],
      3000,
    );
    args =
      upstream?.trim() === `refs/heads/${localName}\t${ref}`
        ? ['switch', '--no-guess', '--', localName]
        : ['switch', '--track', '--', ref];
  }
  await new Promise<void>((resolve, reject) => {
    execFile(
      'git',
      args,
      { cwd: directory, timeout: 10_000, windowsHide: true },
      (error, _stdout, stderr) =>
        error ? reject(new Error(stderr.trim() || error.message)) : resolve(),
    );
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
  return launchProjectApp(
    'VS Code',
    executable,
    remoteAuthority ? ['--remote', remoteAuthority, path] : [path],
  );
}

function launchProjectApp(name: string, executable: string, args: string[]): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(executable, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    });
    child.once('error', (error) => reject(new Error(`启动 ${name} 失败：${error.message}`)));
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}
