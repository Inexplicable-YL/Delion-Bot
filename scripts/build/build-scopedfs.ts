import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const output = join(root, '.build', 'scopedfs');

const localGo = join(root, '.tools', 'go', 'bin', process.platform === 'win32' ? 'go.exe' : 'go');
const go = existsSync(localGo) ? localGo : 'go';
mkdirSync(output, { recursive: true });
for (const binary of ['scopedfs', 'ssh-askpass']) {
  const name = process.platform === 'win32' ? `${binary}.exe` : binary;
  const result = spawnSync(go, ['build', '-trimpath', '-o', join(output, name), '.'], {
    cwd: join(root, 'helper', binary),
    env: {
      PATH: process.env.PATH,
      PATHEXT: process.env.PATHEXT,
      HOME: process.env.HOME,
      USERPROFILE: process.env.USERPROFILE,
      LOCALAPPDATA: process.env.LOCALAPPDATA,
      SystemRoot: process.env.SystemRoot,
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
      GOENV: 'off',
      GOTOOLCHAIN: 'local',
      GOPROXY: 'off',
      CGO_ENABLED: '0',
    },
    stdio: 'inherit',
    windowsHide: true,
  });
  if (result.error && 'code' in result.error && result.error.code === 'ENOENT') {
    console.error('未找到 Go。请安装 Go 1.25.2 或更高版本，并把 go 加到 PATH。');
  } else if (result.error) throw result.error;
  if (result.status !== 0) {
    process.exitCode = result.status ?? 1;
    break;
  }
}
