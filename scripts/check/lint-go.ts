import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('../../helper/', import.meta.url));
const format = spawnSync('gofmt', ['-l', '.'], {
  cwd,
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'inherit'],
});
if (format.error) throw format.error;
if (format.status !== 0) process.exit(format.status ?? 1);
if (format.stdout.trim()) {
  console.error('Run gofmt on these files under helper/\n' + format.stdout.trim());
  process.exit(1);
}

const packages = process.platform === 'linux' ? ['./...'] : ['./scope', './scopedfs'];
const vet = spawnSync('go', ['vet', ...packages], { cwd, stdio: 'inherit' });
if (vet.error) throw vet.error;
process.exitCode = vet.status ?? 1;
