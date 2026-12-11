import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { closeDatabase, getDatabase, openDatabase } from '../../../../src/app/main/database';
import { remotesSchema } from '../../../../src/modules/remotes/data/schema';
import { workspaceSchema } from '../../../../src/modules/workspace/data/schema';
import { linkProjectFolder } from '../../../../src/modules/workspace/main/entries';
import {
  projectBranch,
  projectBranches,
  switchProjectBranch,
} from '../../../../src/modules/workspace/main/project';
import { provideTestHostPorts } from '../../../core/host-mock';

it('按来源列出并切换分支', async () => {
  const root = mkdtempSync(join(tmpdir(), 'delion-project-branch-'));
  const cwd = join(root, 'repo');
  try {
    mkdirSync(cwd);
    const git = (...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' });
    git('init', '--initial-branch=main');
    git(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '--allow-empty',
      '-m',
      'initial',
    );
    git('branch', 'feature/note');
    git('tag', 'release');
    git('tag', 'feature/note');

    provideTestHostPorts({
      paths: { userData: () => root, storage: () => join(root, 'storage') },
      database: getDatabase,
    });
    openDatabase([
      { id: 'workspace', schema: workspaceSchema },
      { id: 'remotes', schema: remotesSchema },
    ]);
    const { id } = linkProjectFolder(cwd);
    expect(await projectBranch(id)).toBe('main');
    expect(await projectBranches(id)).toEqual({ local: ['feature/note', 'main'], remote: [] });
    await expect(switchProjectBranch(id, 'release', 'local')).rejects.toThrow(
      '请选择已有的本地分支',
    );
    await switchProjectBranch(id, 'feature/note', 'local');
    expect(await projectBranch(id)).toBe('feature/note');

    git('remote', 'add', 'origin', '.');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    git('update-ref', 'refs/remotes/origin/feature/remote', 'HEAD');
    git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
    git('branch', '--set-upstream-to=origin/main', 'main');
    expect(await projectBranches(id)).toEqual({
      local: ['feature/note', 'main'],
      remote: ['origin/feature/remote', 'origin/main'],
    });

    await switchProjectBranch(id, 'origin/feature/remote', 'remote');
    expect(await projectBranch(id)).toBe('feature/remote');
    expect(git('rev-parse', '--symbolic-full-name', '@{upstream}').toString().trim()).toBe(
      'refs/remotes/origin/feature/remote',
    );
    await switchProjectBranch(id, 'origin/main', 'remote');
    expect(await projectBranch(id)).toBe('main');
  } finally {
    closeDatabase();
    rmSync(root, { recursive: true, force: true });
  }
});
