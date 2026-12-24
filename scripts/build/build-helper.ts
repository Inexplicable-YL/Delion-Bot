import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const outDir = join(root, 'vendor', 'nisyro-helper');
const archFlag = process.argv.indexOf('--arch') + 1;
const arch = archFlag > 0 ? process.argv[archFlag] : null;
if (arch && arch !== 'amd64' && arch !== 'arm64') {
  console.error(`未知架构：${arch}；只支持 amd64 与 arm64。`);
  process.exit(1);
}
const targets = arch
  ? [['linux', arch]]
  : process.argv.includes('--all')
    ? [
        ['linux', 'amd64'],
        ['linux', 'arm64'],
      ]
    : [['linux', 'amd64']];

const probe = spawnSync('go', ['version'], { encoding: 'utf8' });
if (probe.status !== 0) {
  console.error('找不到 go：请先安装 Go 工具链并让它出现在 PATH 上。');
  process.exit(1);
}
console.log(probe.stdout.trim());

mkdirSync(outDir, { recursive: true });
for (const [goos, goarch] of targets) {
  const name = `nisyro-helper-${goos}-${goarch}`;
  const out = join(outDir, name);
  const build = spawnSync('go', ['build', '-trimpath', '-ldflags', '-s -w', '-o', out, './'], {
    cwd: join(root, 'helper'),
    encoding: 'utf8',
    env: { ...process.env, GOOS: goos, GOARCH: goarch, CGO_ENABLED: '0' },
  });
  if (build.status !== 0) {
    console.error(build.stdout, build.stderr);
    process.exit(1);
  }
  const bytes = readFileSync(out);
  const digest = createHash('sha256').update(bytes).digest('hex');
  console.log(`${name}  ${statSync(out).size} 字节  sha256=${digest.slice(0, 16)}…  ${digest}`);
}
