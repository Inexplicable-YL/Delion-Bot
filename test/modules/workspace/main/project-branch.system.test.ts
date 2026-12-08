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

it('切换已有的本地分支并拒绝其他引用', async () => {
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
    expect(await projectBranches(id)).toEqual(['feature/note', 'main']);
    await expect(switchProjectBranch(id, 'release')).rejects.toThrow('请选择已有的本地分支');
    await switchProjectBranch(id, 'feature/note');
    expect(await projectBranch(id)).toBe('feature/note');
  } finally {
    closeDatabase();
    rmSync(root, { recursive: true, force: true });
  }
});
