import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const profileDirectory = () => {
  if (process.platform === 'win32')
    return join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'delion-bot');
  if (process.platform === 'darwin')
    return join(homedir(), 'Library', 'Application Support', 'delion-bot');
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'delion-bot');
};

const workspaceDirectory = () => join(homedir(), 'Documents', 'Delion Bot');

const directoryBytes = (directory: string) =>
  readdirSync(directory, { recursive: true, encoding: 'utf8' }).reduce((total, name) => {
    const stats = statSync(join(directory, name), { throwIfNoEntry: false });
    return total + (stats?.isFile() ? stats.size : 0);
  }, 0);

const megabytes = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

let released = 0;
for (const directory of [profileDirectory(), workspaceDirectory()]) {
  if (!existsSync(directory)) {
    console.log(`不存在，跳过：${directory}`);
    continue;
  }
  const bytes = directoryBytes(directory);
  try {
    rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
  } catch (error) {
    console.error(
      `删除失败：${directory}\n请先退出正在运行的 Delion Bot（pnpm dev），再重新执行。\n${(error as Error).message}`,
    );
    process.exit(1);
  }
  released += bytes;
  console.log(`已删除：${directory}（${megabytes(bytes)}）`);
}
console.log(`重置完成，共释放 ${megabytes(released)}。下次 pnpm dev 会从配置向导开始。`);
