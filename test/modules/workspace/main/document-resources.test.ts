import { mkdtempSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';

const profile = vi.hoisted(() => ({ root: '' }));
profile.root = mkdtempSync(join(tmpdir(), 'delion-document-resource-'));
vi.mock('electron', () => ({ app: { getPath: () => profile.root } }));
vi.mock('../../../../src/modules/workspace/main/entry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../src/modules/workspace/main/entry')>()),
  entry: vi.fn(),
}));
vi.mock('../../../../src/modules/workspace/main/documents', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../src/modules/workspace/main/documents')>()),
  workspaceFilePath: vi.fn(),
  readWorkspaceEntry: vi.fn(() => {
    throw new Error('GUI preview must not be called');
  }),
}));
import { entry } from '../../../../src/modules/workspace/main/entry';
import {
  readWorkspaceEntry,
  workspaceFilePath,
} from '../../../../src/modules/workspace/main/documents';
import {
  resourceDomain,
  workspaceResourceResolver,
} from '../../../../src/modules/workspace/main/read-resource';
import { registerResourceResolver } from '../../../../src/core/capabilities/resources';

const readResourceTool = resourceDomain.commands.read_resource;
registerResourceResolver('workspace', workspaceResourceResolver);

beforeEach(() => vi.clearAllMocks());
afterAll(() => rm(profile.root, { recursive: true, force: true }));

it('returns a skill hint for office documents without opening the file or querying GUI', async () => {
  const name = 'slides.pptx';
  const id = join(profile.root, name);
  vi.mocked(entry).mockReturnValue({
    id,
    name,
    kind: 'file',
    parentId: null,
    updatedAt: '',
  });
  const result = await readResourceTool.execute({ ref: { type: 'workspace', id } });
  expect(result).toMatchObject({
    title: name,
    format: 'file',
    readable: false,
    hint: expect.stringContaining('document-reading'),
  });
  expect(workspaceFilePath).not.toHaveBeenCalled();
  expect(readWorkspaceEntry).not.toHaveBeenCalled();
});

it('classifies extensionless and dotfiles by content: text is readable, binary gets the skill hint', async () => {
  const text = join(profile.root, '.env');
  const binary = join(profile.root, 'core');
  await writeFile(text, 'KEY=value\n');
  await writeFile(binary, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 1, 2]));
  for (const [path, expected] of [
    [text, { format: 'text', text: 'KEY=value\n' }],
    [binary, { format: 'file', readable: false }],
  ] as const) {
    const name = basename(path);
    vi.mocked(entry).mockReturnValue({
      id: path,
      path,
      name,
      kind: 'file',
      parentId: null,
      updatedAt: '',
    });
    vi.mocked(workspaceFilePath).mockResolvedValue(path);
    expect(await readResourceTool.execute({ ref: { type: 'workspace', id: path } })).toMatchObject(
      expected,
    );
  }
});

it('reads and paginates a note with its revision without querying GUI', async () => {
  const id = join(profile.root, 'note.md');
  await writeFile(id, 'abcdef');
  vi.mocked(entry).mockReturnValue({
    id,
    path: id,
    name: 'note.md',
    kind: 'file',
    parentId: null,
    updatedAt: '',
  });
  vi.mocked(workspaceFilePath).mockResolvedValue(id);
  const result = await readResourceTool.execute({
    ref: { type: 'workspace', id },
    offset: 2,
    limit: 2,
  });
  expect(result).toMatchObject({
    format: 'markdown',
    text: 'cd',
    totalCharacters: 6,
    nextOffset: 4,
    revision: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  expect(readWorkspaceEntry).not.toHaveBeenCalled();
});
