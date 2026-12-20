import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { runVcsReads, vcsReadCommands } from '../../../../src/core/agent/sandbox/read-vcs';

it('按操作和参数判断 Git、GitHub CLI 是否只读', () => {
  const root = { host: '/repo' };
  for (const command of [
    'git -C /repo status --short',
    'git diff --cached --stat',
    'git log --oneline -10',
    'git status --short && git diff --stat',
    'git branch --show-current',
    'git grep -n TODO -- src',
    'git blame --line-porcelain a.txt',
    'git tag --list "v*"',
    'git rev-list --count HEAD',
    'git cat-file -t HEAD',
    'gh issue view 123 --comments',
    'gh issue view 123 -c',
    'gh pr view 123 -c',
    'gh pr status -c',
    'gh run list -a',
    'gh run list -c abc123',
    'gh run view 123 -a 2',
    'gh pr list -R owner/repo --state open --json number,title',
    'gh pr view 123 --json title --jq .title',
    'gh run view 123 --exit-status',
    'gh run view 123 --log-failed',
    'gh search prs "repo:owner/repo is:open"',
    'gh search prs --merged "repo:owner/repo is:open"',
    'gh search prs --merged=false "repo:owner/repo is:open"',
    'gh search issues --app dependabot "repo:owner/repo is:open"',
    'gh search prs --app dependabot "repo:owner/repo is:open"',
    'gh api "repos/owner/repo/pulls?per_page=10" -X GET --paginate',
    'gh api repos/owner/repo/pulls -X GET -f state=open',
    'gh api repos/owner/repo/contents/src -q . --include',
    'gh api repos/owner/repo/pulls -X GET --field per_page=10',
  ]) {
    expect(vcsReadCommands(command, 'bash', root), command).not.toBeNull();
  }
  expect(vcsReadCommands('GH.EXE pr checks 123', 'cmd', root)).not.toBeNull();
  expect(vcsReadCommands('git log --format="%h %s"', 'cmd', root)).not.toBeNull();
  for (const command of [
    'git -C .. status',
    'git -c core.fsmonitor=command status',
    'git diff --output=report.txt',
    'git diff --ext-diff',
    'git log --format=%G?',
    'git log --pretty=custom',
    'git branch new-branch',
    'git branch -- new-branch --list',
    'git tag new-tag',
    'git cat-file --filters HEAD:a.txt',
    'git push',
    'git status & git diff',
    'git status && git push',
    'gh pr view 123 --web',
    'gh pr view 123 -w',
    'gh pr view -c https://evil.example/owner/repo',
    'gh pr view --comments https://evil.example/owner/repo',
    'gh pr view --comments=https://evil.example/owner/repo',
    'gh issue view -c https://evil.example/123',
    'gh pr status -c https://evil.example/owner/repo',
    'gh run list -a https://evil.example/owner/repo',
    'gh pr view 123 extra',
    'gh run list 123',
    'gh pr view 123 --conflict-status',
    'gh run view -c abc123',
    'gh pr view 123 --json title --jq env',
    "gh pr view 123 --json title --jq '$ENV'",
    'gh pr create --title example',
    'gh pr merge 123',
    'gh run download 123',
    'gh repo view -R private.example/owner/repo',
    'gh api repos/owner/repo/issues -f title=example',
    'gh api repos/owner/repo/issues --method POST',
    'gh api repos/owner/repo/issues --input request.json',
    'gh api repos/owner/repo/issues --header "X-HTTP-Method-Override: DELETE"',
    'gh api repos/owner/repo/issues -F body=@note.txt -X GET',
    'gh api graphql -f query=mutation',
    'gh api https://private.example/path',
  ]) {
    expect(vcsReadCommands(command, 'bash', root), command).toBeNull();
  }
});

it('Git 状态和差异读取不会刷新索引或调用过滤器', async () => {
  const host = mkdtempSync(join(tmpdir(), 'nisyro-read-git-'));
  const root = { host };
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: host, stdio: ['ignore', 'ignore', 'pipe'] });
  try {
    git('init', '-q');
    git('config', 'core.autocrlf', 'false');
    writeFileSync(join(host, 'a.txt'), 'before\n');
    git('add', '--', 'a.txt');
    git('-c', 'user.email=dev@example.test', '-c', 'user.name=Dev', 'commit', '-qm', 'first');
    writeFileSync(join(host, '.gitattributes'), '*.txt filter=nisyro-test\n');
    git('config', 'filter.nisyro-test.clean', 'printf ran > filter-ran; cat');
    writeFileSync(join(host, 'a.txt'), 'after\n');
    const index = readFileSync(join(host, '.git', 'index'));
    const reads = vcsReadCommands('git status --short && git diff -- a.txt', 'bash', root)!;
    const result = await runVcsReads(reads, root, AbortSignal.timeout(8000));
    expect(result.exitCode).toBe(0);
    expect(result.output).toContain(' M a.txt');
    expect(result.output).toContain('+after');
    expect(readFileSync(join(host, '.git', 'index'))).toEqual(index);
    expect(existsSync(join(host, 'filter-ran'))).toBe(false);
  } finally {
    rmSync(host, { recursive: true, force: true });
  }
});

it('固定 Git 输出格式并覆盖本地签名配置，只读查询不会执行仓库指定的程序', async () => {
  const host = mkdtempSync(join(tmpdir(), 'nisyro-read-git-config-'));
  const root = { host };
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: host, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
  try {
    git('init', '-q');
    git('config', 'core.autocrlf', 'false');
    git('config', 'user.email', 'dev@example.test');
    git('config', 'user.name', 'Dev');
    git('commit', '--allow-empty', '-qm', 'first');
    const head = git('rev-parse', 'HEAD').trim();
    const tree = git('rev-parse', 'HEAD^{tree}').trim();
    const signed = [
      `tree ${tree}`,
      `parent ${head}`,
      'author Dev <dev@example.test> 1700000000 +0000',
      'committer Dev <dev@example.test> 1700000000 +0000',
      'gpgsig -----BEGIN PGP SIGNATURE-----',
      '',
      ' fakesig',
      ' -----END PGP SIGNATURE-----',
      '',
      'signed message',
      '',
    ].join('\n');
    const fakeCommit = execFileSync('git', ['hash-object', '-t', 'commit', '-w', '--stdin'], {
      cwd: host,
      input: signed,
      encoding: 'utf8',
    }).trim();
    git('update-ref', 'HEAD', fakeCommit);
    const marker = join(host, 'gpg-ran.txt');
    const gpg = join(host, process.platform === 'win32' ? 'fake-gpg.cmd' : 'fake-gpg');
    writeFileSync(
      gpg,
      process.platform === 'win32'
        ? '@echo ran>gpg-ran.txt\r\n@echo fakesig\r\n@exit /b 1\r\n'
        : '#!/bin/sh\necho ran > gpg-ran.txt\necho fakesig\nexit 1\n',
    );
    if (process.platform !== 'win32') chmodSync(gpg, 0o755);
    git('config', 'gpg.program', gpg);
    git('config', 'format.pretty', '%G? %h');
    const reads = vcsReadCommands('git log', 'bash', root)!;
    const result = await runVcsReads(reads, root, AbortSignal.timeout(8000));
    expect(result.exitCode).toBe(0);
    expect(result.output).toContain('commit ');
    expect(result.output).toContain('signed message');
    expect(existsSync(marker)).toBe(false);
  } finally {
    rmSync(host, { recursive: true, force: true });
  }
});

it('清空用户 Git 配置后仍允许读取当前仓库', async () => {
  const host = mkdtempSync(join(tmpdir(), 'nisyro-read-git-owner-'));
  const root = { host };
  try {
    execFileSync('git', ['init', '-q'], { cwd: host });
    vi.stubEnv('GIT_TEST_ASSUME_DIFFERENT_OWNER', '1');
    const result = await runVcsReads(
      vcsReadCommands('git status --short', 'bash', root)!,
      root,
      AbortSignal.timeout(8000),
    );
    expect(result.exitCode).toBe(0);
  } finally {
    vi.unstubAllEnvs();
    rmSync(host, { recursive: true, force: true });
  }
});
