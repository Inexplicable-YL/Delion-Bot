import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ root: '' }));
vi.mock('../../../../src/core/agent/session/store', () => ({
  row: (id: string) => ({ project_id: id === 'project' ? 'project' : null, parent_id: null }),
  chatSessionDirectory: (id: string) => join(state.root, id),
}));
import { provideTestHostPorts } from '../../../core/host-mock';
import { hostPorts } from '../../../../src/core/ports';
import { removeUpload } from '../../../../src/modules/chat/main/attachments';

state.root = mkdtempSync(join(tmpdir(), 'delion-attachments-'));
const trash = vi.fn(async (path: string) => rmSync(path));
beforeEach(() => {
  trash.mockClear();
  provideTestHostPorts({ desktop: { ...hostPorts().desktop, trash } });
});
afterAll(() => rmSync(state.root, { recursive: true, force: true }));

it('removes the imported copy without changing the original file', async () => {
  const uploads = join(state.root, 'chat', 'uploads');
  mkdirSync(uploads, { recursive: true });
  const original = join(state.root, 'original.txt');
  const imported = join(uploads, 'original.txt');
  writeFileSync(original, 'original');
  writeFileSync(imported, 'copy');
  const resolved = await realpath(imported);
  await removeUpload({ sessionId: 'chat', path: imported });
  expect(trash).toHaveBeenCalledExactlyOnceWith(resolved);
  expect(existsSync(imported)).toBe(false);
  expect(readFileSync(original, 'utf8')).toBe('original');
});

it('rejects other sessions, paths outside uploads, directories, and project sessions', async () => {
  const uploads = join(state.root, 'owner', 'uploads');
  const other = join(state.root, 'other', 'uploads');
  mkdirSync(uploads, { recursive: true });
  mkdirSync(other, { recursive: true });
  const foreign = join(other, 'foreign.txt');
  const folder = join(uploads, 'folder');
  mkdirSync(folder);
  writeFileSync(foreign, 'private');
  for (const path of [foreign, uploads, folder, state.root])
    await expect(removeUpload({ sessionId: 'owner', path })).rejects.toThrow();
  await expect(removeUpload({ sessionId: 'project', path: foreign })).rejects.toThrow();
  expect(trash).not.toHaveBeenCalled();
  expect(readFileSync(foreign, 'utf8')).toBe('private');
});
