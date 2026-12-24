import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';

export function repositoryFiles(root: string, ...pathspecs: string[]): string[] {
  const paths = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', ...pathspecs],
    { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
  );
  return [
    ...new Set(paths.split('\0').filter((path) => path && existsSync(`${root}/${path}`))),
  ].sort();
}
