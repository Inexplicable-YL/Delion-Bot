import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, expect, it } from 'vitest';
import {
  openProjectWindow,
  userProjectWrite,
} from '../../../../src/core/agent/files/project-capture';
import {
  applyCommitAction,
  comparisonBase,
  gitCommit,
  gitGraph,
  syncGitBranch,
} from '../../../../src/core/agent/files/project-git';
import {
  flushProjectFiles,
  projectTimeline,
  projectTurnRevertState,
  readProjectFileVersion,
  restoreProjectFileVersion,
  revertProjectTurn,
} from '../../../../src/core/agent/files/project-history';
import { hostPorts } from '../../../../src/core/ports';
import { provideTestHostPorts } from '../../host-mock';

let projectId: string;
let root: string;

const git = (args: string[], offsetMs = -60_000) =>
  execFileSync('git', args, {
    cwd: root,
    env: {
      ...process.env,
      GIT_COMMITTER_DATE: new Date(Date.now() + offsetMs).toISOString(),
      GIT_AUTHOR_NAME: 'Tester',
      GIT_AUTHOR_EMAIL: 'tester@example.com',
      GIT_COMMITTER_NAME: 'Tester',
      GIT_COMMITTER_EMAIL: 'tester@example.com',
    },
  }).toString();
const file = (name: string) => join(root, name);
const write = (name: string, text: string) => writeFileSync(file(name), text);
const save = async (name: string, text: string, operation?: 'undo-redo') => {
  userProjectWrite([file(name)], () => write(name, text), operation);
  await flushProjectFiles();
};
const local = async (name: string) =>
  (await projectTimeline(projectId, file(name), 50)).local.map(({ source }) =>
    source.kind === 'user' ? (source.operation ?? 'saved') : source.kind,
  );
const agent = { kind: 'agent' as const, sessionId: randomUUID(), turnId: randomUUID() };

beforeEach(() => {
  projectId = randomUUID();
  root = join(hostPorts().paths.storage(), 'projects', projectId);
  mkdirSync(root, { recursive: true });
  provideTestHostPorts({
    projects: {
      find: (id) => (id === projectId ? { name: 'demo', path: root } : null),
      local: () => [{ id: projectId, name: 'demo', path: root }],
      remoteOf: () => null,
    },
  });
  git(['init', '-q']);
  write('a.md', 'committed');
  write('b.md', 'committed');
  git(['add', '.']);
  git(['commit', '-qm', 'initial']);
});

it('提交图保留合并的两个父提交，区分当前分支与其他分支的历史', async () => {
  git(['branch', '-M', 'main']);
  git(['switch', '-qc', 'feature']);
  write('b.md', 'feature');
  git(['commit', '-qam', 'feature']);
  const feature = git(['rev-parse', 'HEAD']).trim();
  git(['switch', '-q', 'main']);
  git(['commit', '--allow-empty', '-qm', 'empty']);
  const main = git(['rev-parse', 'HEAD']).trim();
  git(['merge', '-q', '--no-ff', '-m', 'merge feature', 'feature']);
  const merge = git(['rev-parse', 'HEAD']).trim();
  git(['switch', '-qc', 'other']);
  git(['commit', '--allow-empty', '-qm', 'other']);
  git(['update-ref', 'refs/remotes/origin/other', 'HEAD']);
  git(['tag', 'preview']);
  git(['tag', '-a', 'v1', '-m', 'release']);
  git(['switch', '-q', 'main']);

  const page = await gitGraph(root, 1, false);
  expect(page.defaultBranch).toBe('main');
  expect(page.hasMore).toBe(true);
  expect(page.commits).toMatchObject([
    { hash: merge, current: true, branches: ['main'], parents: [main, feature] },
  ]);
  expect((await gitCommit(root, merge)).files).toEqual([{ path: 'b.md', status: 'modified' }]);
  const history = await gitGraph(root, 10, false);
  expect(history.commits.map((commit) => commit.message)).toEqual([
    'merge feature',
    'feature',
    'empty',
    'initial',
  ]);
  git(['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/other']);
  const all = await gitGraph(root, 10, true);
  expect(all.defaultBranch).toBe('other');
  expect(all.commits[0]).toMatchObject({
    branches: ['other'],
    remotes: ['origin/other'],
    tags: expect.arrayContaining(['preview', 'v1']),
    current: false,
  });
  expect(all.commits[1]).toMatchObject({ hash: merge, current: true });
});

it('图表按所选提交签出、标记和挑拣，比较使用指定基准并保护未合并分支', async () => {
  git(['branch', '-M', 'main']);
  git(['config', 'user.name', 'Tester']);
  git(['config', 'user.email', 'tester@example.com']);
  const base = git(['rev-parse', 'HEAD']).trim();
  await applyCommitAction(root, base, { kind: 'branch', name: 'topic' });
  write('topic.txt', 'change');
  git(['add', 'topic.txt']);
  git(['commit', '-qm', 'topic']);
  const topic = git(['rev-parse', 'HEAD']).trim();
  await applyCommitAction(root, topic, { kind: 'tag', name: 'sample' });
  await applyCommitAction(root, base, { kind: 'checkout', name: 'main' });
  await expect(applyCommitAction(root, topic, { kind: 'delete', name: 'topic' })).rejects.toThrow();
  write('main.txt', 'base');
  git(['add', 'main.txt']);
  git(['commit', '-qm', 'main']);
  const main = git(['rev-parse', 'HEAD']).trim();
  expect(await comparisonBase(root, topic, 'HEAD', true)).toBe(base);
  expect(await comparisonBase(root, main, 'sample', false)).toBe(topic);
  expect((await gitCommit(root, topic, main)).files).toEqual([
    { path: 'main.txt', status: 'deleted' },
    { path: 'topic.txt', status: 'added' },
  ]);
  await applyCommitAction(root, topic, { kind: 'pick' });
  expect(readFileSync(file('topic.txt'), 'utf8')).toBe('change');
  await applyCommitAction(root, topic, { kind: 'detach' });
  expect(git(['branch', '--show-current']).trim()).toBe('');
  await applyCommitAction(root, topic, { kind: 'delete', name: 'topic' });
  expect(git(['branch', '--list', 'topic'])).toBe('');
  git(['remote', 'add', 'team', file('.git/remote.git')]);
  git(['update-ref', 'refs/remotes/team/topic', topic]);
  await applyCommitAction(root, topic, { kind: 'track', name: 'team/topic' });
  expect(git(['rev-parse', '--abbrev-ref', '@{upstream}']).trim()).toBe('team/topic');
});

it('发布设置上游，按跟踪目标推送、抓取和快进拉取', async () => {
  git(['branch', '-M', 'main']);
  git(['init', '--bare', '-q', '.git/remote.git']);
  git(['remote', 'add', 'team', file('.git/remote.git')]);
  const destination = { branch: 'main', remote: 'team', target: 'main' };
  await syncGitBranch(root, { kind: 'publish', ...destination });
  git(['branch', '-m', 'local']);
  const tracking = { ...destination, branch: 'local' };
  git(['commit', '--allow-empty', '-qm', 'send']);
  expect((await gitGraph(root, 10, true)).upstream).toMatchObject({
    remote: 'team',
    branch: 'main',
    ahead: 1,
    behind: 0,
  });
  await syncGitBranch(root, { kind: 'push', ...tracking });
  git(['switch', '-qc', 'other']);
  git(['commit', '--allow-empty', '-qm', 'receive']);
  const tip = git(['rev-parse', 'HEAD']).trim();
  git(['push', '-q', file('.git/remote.git'), 'HEAD:refs/heads/main']);
  await expect(syncGitBranch(root, { kind: 'pull', ...tracking })).rejects.toThrow();
  git(['switch', '-q', 'local']);
  await syncGitBranch(root, { kind: 'fetch' });
  expect((await gitGraph(root, 10, true)).upstream).toMatchObject({ ahead: 0, behind: 1 });
  await syncGitBranch(root, { kind: 'pull', ...tracking });
  expect(git(['rev-parse', 'HEAD']).trim()).toBe(tip);
  git(['switch', '-q', 'other']);
  git(['commit', '--allow-empty', '-qm', 'remote change']);
  git(['push', '-q', file('.git/remote.git'), 'HEAD:refs/heads/main']);
  git(['switch', '-q', 'local']);
  git(['commit', '--allow-empty', '-qm', 'local change']);
  const localTip = git(['rev-parse', 'HEAD']);
  await expect(syncGitBranch(root, { kind: 'pull', ...tracking })).rejects.toThrow();
  expect(git(['rev-parse', 'HEAD'])).toBe(localTip);
});

it('子目录项目的提交图显示整个仓库的历史，并在提交或切换分支后更新', async () => {
  mkdirSync(file('docs'));
  write('docs/a.md', 'docs');
  git(['add', '.']);
  git(['commit', '-qm', 'docs']);
  git(['commit', '--allow-empty', '-qm', 'outside docs']);
  git(['branch', '-M', 'main']);
  const project = file('docs');

  const graph = await gitGraph(project, 10, false);
  expect(graph.commits[0]).toMatchObject({
    message: 'outside docs',
    current: true,
    branches: ['main'],
  });
  expect(graph.commits).toHaveLength(3);

  git(['switch', '-qc', 'feature']);
  git(['commit', '--allow-empty', '-qm', 'feature']);
  expect((await gitGraph(project, 10, false)).commits[0]).toMatchObject({
    message: 'feature',
    current: true,
    branches: ['feature'],
  });
});

it('先为外部改动补一条工作区记录，再记录保存，首条记录与 HEAD 比较', async () => {
  write('a.md', 'edited elsewhere');
  await save('a.md', 'saved');
  await save('b.md', 'saved b');

  expect(await local('a.md')).toEqual(['saved', 'workspace']);
  expect(await local('b.md')).toEqual(['saved']);
  const [entry] = (await projectTimeline(projectId, file('b.md'), 50)).local;
  const detail = await readProjectFileVersion(
    projectId,
    file('b.md'),
    entry!.fromEventId,
    entry!.toEventId,
  );
  expect(detail.before).toBe('committed');
  expect(detail.after).toBe('saved b');
});

it('命令窗口把期间的改动记给 Agent，没有改动的文件不产生记录', async () => {
  write('b.md', 'dirty before command');
  const close = await openProjectWindow(projectId, agent);
  write('a.md', 'agent edit');
  write('c.md', 'agent created');
  await close();

  expect(await local('a.md')).toEqual(['agent']);
  expect(await local('c.md')).toEqual(['agent']);
  expect(await local('b.md')).toEqual([]);
});

it('提交只清理被提交文件在提交之前的本地记录', async () => {
  await save('a.md', 'draft');
  await save('b.md', 'draft');
  await save('b.md', 'committed', 'undo-redo');
  git(['add', 'a.md']);
  git(['commit', '-qm', 'commit a'], 2000);
  git(['commit', '-qm', 'empty', '--allow-empty'], 2000);

  const timeline = await projectTimeline(projectId, file('a.md'), 50);
  expect(timeline.local).toEqual([]);
  expect(timeline.git?.commits.map(({ message }) => message)).toEqual(['commit a', 'initial']);
  expect(await local('b.md')).toEqual(['undo-redo', 'saved']);
});

it('只改提交说明的 amend 不清理提交之后尚未提交的记录', async () => {
  await save('a.md', 'v1');
  git(['commit', '-qam', 'commit v1'], 2000);
  expect(await local('a.md')).toEqual([]);
  await save('a.md', 'v2');

  git(['commit', '-q', '--amend', '-m', 'reworded'], 3000);

  expect(await local('a.md')).toEqual(['saved']);
});

it('换行转换后与 HEAD 相同的文件不补工作区记录，首条记录与工作区形式的 HEAD 比较', async () => {
  git(['config', 'core.autocrlf', 'true']);
  write('a.md', 'one\r\ntwo\r\n');
  git(['commit', '-qam', 'crlf']);
  await save('a.md', 'one\r\nthree\r\n');

  const [entry] = (await projectTimeline(projectId, file('a.md'), 50)).local;
  expect(await local('a.md')).toEqual(['saved']);
  const detail = await readProjectFileVersion(
    projectId,
    file('a.md'),
    entry!.fromEventId,
    entry!.toEventId,
  );
  expect(detail.before).toBe('one\r\ntwo\r\n');
});

it('还原把选中版本写回文件并记为还原', async () => {
  await save('a.md', 'first');
  const [first] = (await projectTimeline(projectId, file('a.md'), 50)).local;
  await new Promise((resolve) => setTimeout(resolve, 20));
  userProjectWrite([file('a.md')], () => write('a.md', 'second'), 'undo-redo');
  await flushProjectFiles();

  await restoreProjectFileVersion(projectId, file('a.md'), first!.toEventId);

  expect(readFileSync(file('a.md'), 'utf8')).toBe('first');
  expect(await local('a.md')).toEqual(['restore', 'undo-redo', 'saved']);
});

it('重命名把历史迁到新路径', async () => {
  await save('a.md', 'draft');
  const { renameSync } = await import('node:fs');
  userProjectWrite(
    [file('a.md'), file('renamed.md')],
    () => renameSync(file('a.md'), file('renamed.md')),
    'rename',
  );
  await flushProjectFiles();

  expect(await local('a.md')).toEqual([]);
  expect(await local('renamed.md')).toEqual(['rename', 'saved']);
});

it('撤销单轮改动时恢复改动前的项目文件，并记为已撤销', async () => {
  await save('a.md', 'draft');
  const close = await openProjectWindow(projectId, agent);
  write('a.md', 'agent edit');
  write('b.md', 'agent edit');
  write('c.md', 'agent created');
  await close();

  expect(await projectTurnRevertState(projectId, agent.turnId)).toBe('available');
  await revertProjectTurn(projectId, agent.turnId);

  expect(readFileSync(file('a.md'), 'utf8')).toBe('draft');
  expect(readFileSync(file('b.md'), 'utf8')).toBe('committed');
  expect(existsSync(file('c.md'))).toBe(false);
  expect(await local('a.md')).toEqual(['revert', 'agent', 'saved']);
  expect(await projectTurnRevertState(projectId, agent.turnId)).toBe('reverted');
  await expect(revertProjectTurn(projectId, agent.turnId)).rejects.toThrow('已撤销');
});

it('本轮之后文件又被修改时拒绝撤销，不改动任何文件', async () => {
  const close = await openProjectWindow(projectId, agent);
  write('a.md', 'agent edit');
  write('b.md', 'agent edit');
  await close();
  await save('b.md', 'user edit');

  await expect(revertProjectTurn(projectId, agent.turnId)).rejects.toThrow('1 个文件');
  expect([readFileSync(file('a.md'), 'utf8'), readFileSync(file('b.md'), 'utf8')]).toEqual([
    'agent edit',
    'user edit',
  ]);
});

it('非 Git 项目中命令改动了未记录内容的已有文件时拒绝撤销，不改动任何文件', async () => {
  rmSync(join(root, '.git'), { recursive: true, force: true });
  const close = await openProjectWindow(projectId, agent);
  write('a.md', 'agent edit');
  write('c.md', 'agent created');
  await close();

  expect(await local('a.md')).toEqual(['agent', 'workspace']);
  await expect(revertProjectTurn(projectId, agent.turnId)).rejects.toThrow('没有保存改动前的内容');
  expect([readFileSync(file('a.md'), 'utf8'), existsSync(file('c.md'))]).toEqual([
    'agent edit',
    true,
  ]);
});
