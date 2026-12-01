import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  DocumentContent,
  WorkspaceEntry,
} from '../../../../../src/modules/workspace/contract';

const invoke = vi.hoisted(() => {
  const invoke = vi.fn();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { delionBot: { bridge: { invoke, subscribe: () => () => {} } } },
  });
  return invoke;
});

import { readDocument } from '../../../../../src/modules/document/view/tab/document-content';
import { useWorkspaceStore } from '../../../../../src/modules/workspace/view';

const content: DocumentContent = { title: 'a.md', format: 'markdown', text: 'x', revision: 'r1' };

const entry = (over: Partial<WorkspaceEntry> & { id: string }): WorkspaceEntry => ({
  parentId: null,
  name: 'a.md',
  kind: 'file',
  sourceId: null,
  updatedAt: '',
  ...over,
});

function install() {
  invoke.mockImplementation(async (channel: string) => {
    if (channel === 'workspace:read') return content;
    if (channel === 'workspace:readSource') return { ...content, title: 'source' };
    if (channel === 'workspace:readRemoteDocument') return { ...content, title: 'remote' };
    return null;
  });
  return invoke;
}

const workspace = (entries: WorkspaceEntry[]) =>
  useWorkspaceStore.setState((state) => ({ workspace: { ...state.workspace, entries } }));

afterEach(() => {
  invoke.mockReset();
  useWorkspaceStore.setState((state) => ({ workspace: { ...state.workspace, entries: [] } }));
});

describe('统一的内容读取', () => {
  it('工作区文件按条目读取，并标记要跟随磁盘', async () => {
    const call = install();
    const entries = [entry({ id: 'file-1' })];
    const loaded = await readDocument({ entryId: 'file-1' }, entries);

    expect(call).toHaveBeenCalledWith('workspace:read', 'file-1');
    expect(loaded).toMatchObject({ watchesDisk: true, sourceId: null });
    expect(loaded.entry?.id).toBe('file-1');
  });

  it('带来源的条目读来源，不再读条目本身', async () => {
    const call = install();
    const entries = [entry({ id: 'mail-1', kind: 'source', sourceId: 'mail:7', name: '邮件' })];
    const loaded = await readDocument({ entryId: 'mail-1' }, entries);

    expect(call).toHaveBeenCalledWith('workspace:readSource', 'mail:7');
    expect(loaded).toMatchObject({ watchesDisk: false, sourceId: 'mail:7' });
  });

  it('资料引用直接读来源', async () => {
    const call = install();
    const loaded = await readDocument({ sourceId: 'mail:7' }, []);

    expect(call).toHaveBeenCalledWith('workspace:readSource', 'mail:7');
    expect(loaded).toMatchObject({ entry: undefined, watchesDisk: false });
  });

  it('远端节点走远端读取，不看本地磁盘', async () => {
    const call = install();
    const id = '00000000-0000-4000-8000-000000000002:/src/readme.md';
    const loaded = await readDocument({ entryId: id }, []);

    expect(call).toHaveBeenCalledWith('workspace:readRemoteDocument', {
      projectId: '00000000-0000-4000-8000-000000000002',
      path: '/src/readme.md',
    });
    expect(loaded).toMatchObject({ watchesDisk: false, sourceId: null });
  });

  it('不在工作区里的 id 仍然按条目读取', async () => {
    const call = install();
    await readDocument({ entryId: 'gone' }, []);

    expect(call).toHaveBeenCalledWith('workspace:read', 'gone');
  });

  it('store 里已经有条目时与传入的条目等价', async () => {
    install();
    workspace([entry({ id: 'file-1' })]);
    const loaded = await readDocument(
      { entryId: 'file-1' },
      useWorkspaceStore.getState().workspace.entries,
    );
    expect(loaded.entry?.kind).toBe('file');
  });
});
