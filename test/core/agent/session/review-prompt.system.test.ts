import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SessionRow } from '../../../../src/core/agent/session/store';

const scope = vi.hoisted(() => ({ host: '' }));
vi.mock('../../../../src/core/agent/sandbox/mode', () => ({
  scopedDirectories: () => [{ host: scope.host }],
}));
import { reviewPrompt } from '../../../../src/core/agent/session/review-prompt';

let root: string;
const project = { project_id: 'project' } as SessionRow;
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Tester',
      GIT_AUTHOR_EMAIL: 'tester@example.com',
      GIT_COMMITTER_NAME: 'Tester',
      GIT_COMMITTER_EMAIL: 'tester@example.com',
    },
  }).toString();
const commit = (cwd: string, name: string) => {
  writeFileSync(join(cwd, name), name);
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-qm', name);
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'delion-review-'));
  const upstream = join(root, 'upstream');
  mkdirSync(upstream);
  git(upstream, 'init', '-q', '-b', 'main');
  commit(upstream, 'a.txt');
  git(root, 'clone', '-q', upstream, 'work');
  scope.host = join(root, 'work');
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

it('只在 Git 仓库的项目会话里审查', async () => {
  await expect(reviewPrompt({ project_id: null } as SessionRow, '')).rejects.toThrow(
    '代码审查需要在 Git 仓库的项目会话中使用',
  );
  scope.host = mkdtempSync(join(root, 'plain-'));
  await expect(reviewPrompt(project, '')).rejects.toThrow(
    '代码审查需要在 Git 仓库的项目会话中使用',
  );
});

it('先看工作区，工作区干净再看当前分支相对远端主分支的提交', async () => {
  await expect(reviewPrompt(project, '')).rejects.toThrow(
    '没有未提交的改动，当前分支相对「origin/main」也没有新的提交',
  );
  writeFileSync(join(scope.host, 'b.txt'), 'new');
  expect(await reviewPrompt(project, '')).toContain('(staged, unstaged, and untracked files)');
  git(scope.host, 'checkout', '-q', '-b', 'feature');
  commit(scope.host, 'b.txt');
  const prompt = await reviewPrompt(project, '');
  expect(prompt).toContain('`feature` against the base branch `origin/main` (1 commit)');
  expect(prompt).toContain('`git diff origin/main...feature`');
  expect(prompt).not.toContain('is not checked out');
  expect(prompt).toContain('[P0]');
});

it('可以指定分支和参照分支，没有远端主分支时退回本地 main', async () => {
  git(scope.host, 'checkout', '-q', '-b', 'feature');
  commit(scope.host, 'b.txt');
  commit(scope.host, 'c.txt');
  git(scope.host, 'checkout', '-q', 'main');
  git(scope.host, 'remote', 'set-head', 'origin', '-d');
  git(scope.host, 'branch', '-q', '-m', 'main', 'trunk');
  await expect(reviewPrompt(project, 'feature')).resolves.toContain(
    '`feature` against the base branch `origin/main` (2 commits)',
  );
  git(scope.host, 'branch', '-q', '-m', 'trunk', 'main');
  const prompt = await reviewPrompt(project, 'feature');
  expect(prompt).toContain('`feature` against the base branch `main` (2 commits)');
  expect(prompt).toContain('read its files with `git show feature:<path>`');
  await expect(reviewPrompt(project, 'feature feature~1')).resolves.toContain('(1 commit)');
  await expect(reviewPrompt(project, 'main feature')).rejects.toThrow(
    '「main」相对「feature」没有新的提交',
  );
  await expect(reviewPrompt(project, 'nope')).rejects.toThrow('找不到分支「nope」');
  await expect(reviewPrompt(project, '--all')).rejects.toThrow('找不到分支「--all」');
  await expect(reviewPrompt(project, 'a b c')).rejects.toThrow('用法：/代码审查 [分支] [参照分支]');
});
