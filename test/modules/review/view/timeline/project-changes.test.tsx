// @vitest-environment jsdom
import { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { EditorView } from '@codemirror/view';
import { createTwoFilesPatch } from 'diff';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { FileChangeDetail } from '../../../../../src/core/protocol/agent';
import type { UncommittedChanges } from '../../../../../src/core/protocol/changes';
import type { DocumentContent } from '../../../../../src/modules/workspace/contract';
import { workspaceClient } from '../../../../../src/modules/workspace/view';
import type { reviewClient } from '../../../../../src/modules/review/view/client';
import { layoutCommits } from '../../../../../src/modules/review/view/timeline/commit-graph';

const { api, delion } = vi.hoisted(() => {
  const api = {
    projectGraph: vi.fn<typeof reviewClient.projectGraph>(),
    projectCommitUrl: vi.fn<typeof reviewClient.projectCommitUrl>().mockResolvedValue(null),
    applyCommitAction: vi.fn<typeof reviewClient.applyCommitAction>(),
    syncGitBranch: vi.fn<typeof reviewClient.syncGitBranch>(),
    readUncommittedChanges: vi.fn<(projectId: string) => Promise<UncommittedChanges>>(),
    readUncommittedFileChange:
      vi.fn<(input: { projectId: string; path: string }) => Promise<FileChangeDetail>>(),
    readDocument: vi.fn<(id: string) => Promise<DocumentContent>>(),
    saveNote: vi.fn<(input: { id: string; text: string; revision: string }) => Promise<string>>(),
  };
  const delion = {
    bridge: {
      invoke: (channel: string, input: never) => {
        if (channel === 'document:read') return api.readDocument(input);
        if (channel === 'document:saveNote') return api.saveNote(input);
        return api[channel.slice('review:'.length) as keyof typeof api](input);
      },
      subscribe: () => () => {},
    },
  } as unknown as NonNullable<typeof window.delionBot>;
  window.delionBot = delion;
  return { api, delion };
});
import { useDocumentDrafts } from '../../../../../src/modules/document/view';
import { ProjectChanges } from '../../../../../src/modules/review/view/timeline/ProjectChanges';
import { ReviewTab } from '../../../../../src/modules/review/view/tab/ReviewTab';
import { reviewTabId } from '../../../../../src/modules/review/view/tab/tab-id';

const projectId = '0197d5a2-7b1e-7cc2-9f3a-5e6d1c2b3a4d';

const detailOf = (path: string): FileChangeDetail => ({
  path,
  status: 'modified',
  beforeBytes: 1,
  afterBytes: 2,
  textDiff: true,
  before: '旧\n',
  after: '新\n',
  patch: `@@ -1,1 +1,1 @@\n-旧\n+${path}\n`,
  note: null,
});

function summaryFixture(overrides: Partial<UncommittedChanges> = {}): UncommittedChanges {
  return {
    available: true,
    reason: null,
    cwd: 'E:\\workspace\\Test',
    repositoryRoot: 'E:\\workspace\\Test',
    head: '812a85afe35c1c1ea9b4b2a56dd7aa4f33254f10',
    warnings: [],
    files: [
      { path: 'src/app.ts', status: 'modified', beforeBytes: 10, afterBytes: 20, textDiff: true },
      { path: 'new.py', status: 'added', beforeBytes: null, afterBytes: 5, textDiff: true },
    ],
    ...overrides,
  };
}

let host: HTMLDivElement;
let root: Root;

let queryClient: QueryClient;

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
const diffEditor = () => {
  const element = host.querySelector<HTMLElement>('.cm-editor:last-child');
  return element ? EditorView.findFromDOM(element) : null;
};

const onOpen = vi.fn();
const onOpenFile = vi.fn();

async function render() {
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <ProjectChanges
          projectId={projectId}
          activeTab={null}
          activeFile={null}
          onOpen={onOpen}
          onOpenFile={onOpenFile}
        />
      </QueryClientProvider>,
    ),
  );
  await settle();
}

beforeEach(() => {
  vi.spyOn(workspaceClient, 'projectBranch').mockResolvedValue('main');
  api.projectGraph.mockResolvedValue({
    commits: [],
    hasMore: false,
    head: null,
    branch: 'main',
    defaultBranch: 'main',
    remoteNames: [],
    upstream: null,
  });
  api.readUncommittedChanges.mockImplementation(async () => summaryFixture());
  api.readUncommittedFileChange.mockImplementation(async ({ path }) => detailOf(path));
  api.readDocument.mockResolvedValue({
    title: 'app.ts',
    format: 'text',
    text: '新\n',
    revision: 'r1',
  });
  api.saveNote.mockResolvedValue('r2');
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Range.prototype.getClientRects ??= () => Object.assign([], { item: () => null });
  Range.prototype.getBoundingClientRect ??= () => new DOMRect();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  window.delionBot = delion;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  delete window.delionBot;
  queryClient.clear();
  useDocumentDrafts.setState({ drafts: {} });
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('保留保存失败的 diff 草稿，并从错误提示重试保存', async () => {
  const entryId = 'E:\\workspace\\Test\\src\\app.ts';
  const tabId = reviewTabId({ kind: 'uncommitted', projectId, path: 'src/app.ts' });
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <ReviewTab groupId="primary" tabId={tabId} />
      </QueryClientProvider>,
    ),
  );
  await vi.waitFor(() => expect(useDocumentDrafts.getState().drafts[entryId]).toBeDefined());
  api.saveNote.mockRejectedValueOnce(new Error('保存冲突'));
  await act(async () => {
    useDocumentDrafts.getState().edit(entryId, '尚未保存');
    await useDocumentDrafts.getState().save(entryId);
  });
  expect(useDocumentDrafts.getState().drafts[entryId]).toMatchObject({
    text: '尚未保存',
    error: '保存冲突',
  });
  expect(api.readDocument).toHaveBeenCalledTimes(1);
  expect(api.readUncommittedFileChange).toHaveBeenCalledTimes(1);

  await act(async () => host.querySelector<HTMLButtonElement>('[role="alert"] button')!.click());
  expect(api.saveNote).toHaveBeenLastCalledWith({ id: entryId, text: '尚未保存', revision: 'r1' });
  expect(useDocumentDrafts.getState().drafts[entryId]).toMatchObject({
    saved: '尚未保存',
    error: null,
  });
});

it('直接编辑 Markdown 差异预览，还原独立改动块，并将撤销后的正文保存到工作树', async () => {
  const path = 'guide.md';
  const entryId = 'E:\\workspace\\Test\\guide.md';
  const before = '**old**\r\n\r\nKeep\r\n\r\nRemoved\r\n\r\nEnd';
  const after = '**new**\r\n\r\nKeep\r\n\r\nEnd';
  const edited = after.replace('new', 'new!');
  const tabId = reviewTabId({ kind: 'uncommitted', projectId, path });
  api.readUncommittedFileChange.mockResolvedValue({
    ...detailOf(path),
    before,
    after,
    patch: createTwoFilesPatch(path, path, before, after),
  });
  api.readDocument.mockResolvedValue({
    title: path,
    format: 'markdown',
    text: after,
    revision: 'r1',
  });
  await import('../../../../../src/modules/review/view/diff/MarkdownDiff');
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <ReviewTab groupId="primary" tabId={tabId} />
      </QueryClientProvider>,
    ),
  );
  const editable = () => host.querySelector<HTMLElement>('article[contenteditable="true"]');
  await vi.waitFor(() => expect(editable()).not.toBeNull());
  expect(host.querySelectorAll('article[contenteditable="true"]')).toHaveLength(1);
  const draftText = () => useDocumentDrafts.getState().drafts[entryId]?.text;
  const buttons = (label: string) =>
    host.querySelectorAll<HTMLButtonElement>(`button[aria-label="${label}"]`);
  const shortcut = (key: string) =>
    act(async () =>
      editable()!.dispatchEvent(
        new KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true, cancelable: true }),
      ),
    );

  await act(async () => {
    const word = editable()!.querySelector('strong mark')!.firstChild!;
    document.getSelection()!.collapse(word, 3);
    editable()!.dispatchEvent(
      new InputEvent('beforeinput', {
        bubbles: true,
        cancelable: true,
        inputType: 'insertText',
        data: '!',
      }),
    );
  });
  expect(editable()!.querySelector('strong')?.textContent).toBe('new!');
  expect(draftText()).toBe(edited);
  await shortcut('z');
  expect(draftText()).toBe(after);
  await act(async () => buttons('重做')[0]!.click());
  expect(draftText()).toBe(edited);

  expect(buttons('还原块')).toHaveLength(2);
  await act(async () => buttons('还原块')[0]!.click());
  expect(draftText()).toBe(after.replace('new', 'old'));
  await act(async () => buttons('还原块')[0]!.click());
  expect(draftText()).toBe(before);
  await act(async () => buttons('撤销')[0]!.click());
  await shortcut('s');
  expect(api.saveNote).toHaveBeenLastCalledWith({
    id: entryId,
    text: after.replace('new', 'old'),
    revision: 'r1',
    undoRedo: true,
  });
});

it('切回工作树 diff 时先显示缓存，再应用后台读取的新内容', async () => {
  const entryId = 'E:\\workspace\\Test\\src\\app.ts';
  const path = 'src/app.ts';
  const tabId = reviewTabId({ kind: 'uncommitted', projectId, path });
  const showDiff = () =>
    act(async () =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <ReviewTab groupId="primary" tabId={tabId} />
        </QueryClientProvider>,
      ),
    );
  const shown = () => diffEditor()?.state.sliceDoc();
  await showDiff();
  await vi.waitFor(() => expect(useDocumentDrafts.getState().drafts[entryId]).toBeDefined());
  expect(shown()).toBe('新\n');

  await act(async () => root.render(null));
  expect(useDocumentDrafts.getState().drafts[entryId]).toBeUndefined();
  const detail = Promise.withResolvers<FileChangeDetail>();
  const file = Promise.withResolvers<DocumentContent>();
  api.readUncommittedFileChange.mockReturnValueOnce(detail.promise);
  api.readDocument.mockReturnValueOnce(file.promise);

  await showDiff();
  expect(shown()).toBe('新\n');
  expect(api.readUncommittedFileChange).toHaveBeenCalledTimes(2);
  expect(api.readDocument).toHaveBeenCalledTimes(2);

  await act(async () => {
    detail.resolve({ ...detailOf(path), after: '外部修改\n' });
    file.resolve({ title: 'app.ts', format: 'text', text: '外部修改\n', revision: 'r2' });
  });
  await vi.waitFor(() => expect(shown()).toBe('外部修改\n'));
});

it('刷新发现文件已无未提交改动后，旧差异不可还原或编辑', async () => {
  const tabId = reviewTabId({ kind: 'uncommitted', projectId, path: 'src/app.ts' });
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <ReviewTab groupId="primary" tabId={tabId} />
      </QueryClientProvider>,
    ),
  );
  await vi.waitFor(() => expect(diffEditor()?.state.readOnly).toBe(false));
  expect(host.querySelector('button[aria-label="还原块"]')).not.toBeNull();

  api.readUncommittedFileChange.mockRejectedValue(new Error('此文件当前没有未提交改动'));
  await act(async () => {
    await queryClient.invalidateQueries({ queryKey: ['review', 'uncommitted-file', projectId] });
  });
  await vi.waitFor(() => expect(diffEditor()?.state.readOnly).toBe(true));
  expect(diffEditor()?.state.sliceDoc()).toBe('新\n');
  expect(host.querySelector('button[aria-label="还原块"]')).toBeNull();
  expect(api.saveNote).not.toHaveBeenCalled();
});

it('切换内联和并排布局时保留展开全部的状态', async () => {
  const path = 'fixture';
  const tabId = reviewTabId({ kind: 'uncommitted', projectId, path });
  const tail = Array.from({ length: 12 }, (_, index) => `line ${index}`).join('\n');
  api.readUncommittedFileChange.mockResolvedValue({
    ...detailOf(path),
    before: `before\n${tail}`,
    after: `after\n${tail}`,
  });
  api.readDocument.mockResolvedValue({ title: path, format: 'text', text: `after\n${tail}` });
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <ReviewTab groupId="primary" tabId={tabId} />
      </QueryClientProvider>,
    ),
  );
  await vi.waitFor(() => expect(diffEditor()?.state.readOnly).toBe(false));
  const button = (label: string) =>
    host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  await act(async () => button('展开所有未修改的代码').click());
  const select = async (layout: string) => {
    await act(async () =>
      button('差异布局').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
      ),
    );
    const option = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(
      (item) => item.textContent?.startsWith(layout),
    )!;
    await act(async () => option.click());
  };

  await select('并排');
  expect(host.querySelectorAll('[role="textbox"]')).toHaveLength(2);
  expect(button('收起所有未修改的代码')?.getAttribute('aria-pressed')).toBe('true');
  await select('内联');
  expect(host.querySelectorAll('[role="textbox"]')).toHaveLength(1);
  expect(button('收起所有未修改的代码')?.getAttribute('aria-pressed')).toBe('true');
});

it('分支线连接两个父提交，并在共同祖先处汇合', () => {
  const rows = layoutCommits([
    { hash: 'merge', parents: ['main', 'feature'] },
    { hash: 'feature', parents: ['base'] },
    { hash: 'main', parents: ['base'] },
    { hash: 'base', parents: [] },
  ]);
  const [merge, feature, main, base] = rows;
  expect(merge!.outgoing.map((line) => line.to)).toEqual([main!.column, feature!.column]);
  expect(feature!.through).toMatchObject([{ from: merge!.column, to: main!.column }]);
  expect(main!.through).toMatchObject([{ from: feature!.outgoing[0]!.to, to: base!.column }]);
  expect(main!.outgoing).toMatchObject([{ to: base!.column }]);
  expect(base!.color).toBe(merge!.color);
});

it('工作区干净时仍显示当前分支并可从图表打开提交详情', async () => {
  const hash = 'a'.repeat(40);
  api.readUncommittedChanges.mockResolvedValue(summaryFixture({ head: hash, files: [] }));
  vi.mocked(workspaceClient.projectBranch).mockResolvedValue('feature/graph');
  api.projectGraph.mockResolvedValue({
    head: hash,
    branch: 'feature/graph',
    defaultBranch: 'release',
    remoteNames: ['origin'],
    upstream: null,
    commits: [
      {
        hash,
        parents: [],
        author: 'Tester',
        email: 'tester@example.com',
        at: '2026-12-01T00:00:00Z',
        message: 'initial',
        current: true,
        branches: ['feature/graph', 'release', 'maintenance'],
        remotes: ['origin/feature/graph', 'origin/maintenance'],
        tags: ['v1', 'latest'],
      },
    ],
    hasMore: false,
  });
  await render();
  const commit = () => host.querySelector<HTMLButtonElement>('li button');
  await vi.waitFor(() => expect(commit()).not.toBeNull());
  expect(host.querySelector('[title="feature/graph"]')).not.toBeNull();
  const badges = Array.from(
    commit()!.querySelectorAll('[role="img"]'),
    (badge) => badge.textContent,
  );
  expect(badges).toEqual(['feature/graph', 'release', 'origin/feature/graph', 'v1', 'latest']);
  expect(commit()!.getAttribute('aria-description')).toContain('origin/maintenance');
  await act(async () => commit()!.click());
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(reviewTabId({ kind: 'commit', projectId, hash }));
});

it.each([
  { badge: 'release', action: { kind: 'checkout', name: 'release' } },
  { badge: null, action: { kind: 'detach' } },
])('从图表签出所点的分支或历史提交 $badge', async ({ badge, action }) => {
  const hash = 'b'.repeat(40);
  api.projectGraph.mockResolvedValue({
    head: 'a'.repeat(40),
    branch: 'main',
    defaultBranch: 'release',
    remoteNames: [],
    upstream: null,
    hasMore: false,
    commits: [
      {
        hash,
        parents: [],
        author: 'Tester',
        email: 'tester@example.com',
        at: '2026-12-01T00:00:00Z',
        message: 'initial',
        current: false,
        branches: badge ? ['other', badge] : [],
        remotes: [],
        tags: [],
      },
    ],
  });
  await render();
  const selector = `li button[aria-description^="${hash.slice(0, 7)}"]${badge ? ' [role="img"]' : ''}`;
  await vi.waitFor(() => expect(host.querySelector(selector)).not.toBeNull());
  await act(async () => {
    host
      .querySelector(selector)!
      .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
  });
  const submenu = document.querySelector<HTMLElement>('[role="menuitem"][aria-haspopup="menu"]');
  if (badge) await act(async () => submenu!.click());
  else expect(submenu).toBeNull();
  await act(async () =>
    Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
      .find((item) => item.textContent === (badge ?? '签出（已分离）'))!
      .click(),
  );
  await act(async () =>
    document.querySelector<HTMLButtonElement>('[role="dialog"] [type="submit"]')!.click(),
  );
  await vi.waitFor(() =>
    expect(api.applyCommitAction).toHaveBeenCalledExactlyOnceWith({ projectId, hash, action }),
  );
});

it('右键创建分支需确认，取消保留原分支', async () => {
  const hash = 'a'.repeat(40);
  api.readUncommittedChanges.mockResolvedValue(summaryFixture({ head: hash, files: [] }));
  api.projectGraph.mockResolvedValue({
    head: hash,
    branch: 'main',
    defaultBranch: 'main',
    remoteNames: [],
    upstream: null,
    hasMore: false,
    commits: [
      {
        hash,
        parents: [],
        author: 'Tester',
        email: 'tester@example.com',
        at: '2026-12-01T00:00:00Z',
        message: 'initial',
        current: true,
        branches: ['main'],
        remotes: [],
        tags: [],
      },
    ],
  });
  await render();
  const open = async () => {
    await vi.waitFor(() => expect(host.querySelector('li button')).not.toBeNull());
    await act(async () => {
      host
        .querySelector('li button')!
        .dispatchEvent(
          new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }),
        );
    });
    await act(async () =>
      Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
        .find((item) => item.textContent === '创建分支…')!
        .click(),
    );
  };
  await open();
  await act(async () =>
    document.querySelector<HTMLButtonElement>('[role="dialog"] form button')!.click(),
  );
  expect(api.applyCommitAction).not.toHaveBeenCalled();
  await open();
  const field = document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      field,
      'feature/test',
    );
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () =>
    document.querySelector<HTMLButtonElement>('[role="dialog"] [type="submit"]')!.click(),
  );
  await vi.waitFor(() =>
    expect(api.applyCommitAction).toHaveBeenCalledExactlyOnceWith({
      projectId,
      hash,
      action: { kind: 'branch', name: 'feature/test' },
    }),
  );
});

it('发布分支需确认远程目标后才执行', async () => {
  api.projectGraph.mockResolvedValue({
    commits: [],
    hasMore: false,
    head: 'a'.repeat(40),
    branch: 'feature',
    defaultBranch: 'main',
    remoteNames: ['team'],
    upstream: null,
  });
  api.syncGitBranch.mockResolvedValue(undefined);
  await render();
  const publish = () => host.querySelector<HTMLButtonElement>('[aria-label="发布分支"]');
  await vi.waitFor(() => expect(publish()).not.toBeNull());
  await act(async () => publish()!.click());
  expect(api.syncGitBranch).not.toHaveBeenCalled();
  await act(async () =>
    document.querySelector<HTMLButtonElement>('[role="dialog"] button:last-child')!.click(),
  );
  await vi.waitFor(() =>
    expect(api.syncGitBranch).toHaveBeenCalledExactlyOnceWith({
      projectId,
      action: { kind: 'publish', branch: 'feature', remote: 'team', target: 'feature' },
    }),
  );
});

it('图表靠近底部时加载下一页，到末页后停止观察', async () => {
  const observers = new Set<() => void>();
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      readonly enter: () => void;
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        this.enter = () => callback([{ isIntersecting: true }]);
      }
      observe() {
        observers.add(this.enter);
      }
      disconnect() {
        observers.delete(this.enter);
      }
    },
  );
  api.projectGraph.mockResolvedValueOnce({
    head: 'a'.repeat(40),
    branch: 'main',
    defaultBranch: 'main',
    upstream: null,
    remoteNames: [],
    commits: [],
    hasMore: true,
  });
  await render();
  await vi.waitFor(() => expect(observers.size).toBe(1));
  const first = api.projectGraph.mock.calls[0]![0];
  await act(async () => {
    for (const enter of observers) enter();
  });
  await vi.waitFor(() =>
    expect(api.projectGraph).toHaveBeenLastCalledWith({ ...first, limit: first.limit * 2 }),
  );
  await settle();
  expect(observers.size).toBe(0);
});

it('默认展示全部分支，筛选当前分支不切换工作区', async () => {
  await render();
  await vi.waitFor(() =>
    expect(api.projectGraph).toHaveBeenCalledWith(
      expect.objectContaining({ projectId, allBranches: true }),
    ),
  );
  const trigger = host.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!;
  await act(async () =>
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })),
  );
  const all = document.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="false"]')!;
  await act(async () => all.click());
  expect(api.projectGraph).toHaveBeenLastCalledWith(
    expect.objectContaining({ projectId, allBranches: false }),
  );
  expect(onOpen).not.toHaveBeenCalled();
});

it('非 Git 目录不读取文件详情', async () => {
  api.readUncommittedChanges.mockResolvedValue(
    summaryFixture({ available: false, reason: 'not-git', files: [] }),
  );
  await render();
  expect(api.projectGraph).not.toHaveBeenCalled();
  expect(api.readUncommittedFileChange).not.toHaveBeenCalled();
});

it('新增文件从项目工作目录直接打开', async () => {
  await render();
  await act(async () => host.querySelector<HTMLButtonElement>('[title="new.py"]')!.click());
  expect(onOpenFile).toHaveBeenCalledExactlyOnceWith('E:\\workspace\\Test\\new.py');
  expect(onOpen).not.toHaveBeenCalled();
});

it('点击文件才打开对应的 diff 标签，刷新列表不会打开其他标签', async () => {
  await render();
  expect(api.readUncommittedFileChange).not.toHaveBeenCalled();

  await act(async () => {
    host.querySelector<HTMLButtonElement>('[title="src/app.ts"]')!.click();
  });
  const tabId = reviewTabId({ kind: 'uncommitted', projectId, path: 'src/app.ts' });
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(tabId);

  api.readUncommittedChanges.mockResolvedValue(
    summaryFixture({
      files: [
        { path: 'gone.log', status: 'deleted', beforeBytes: 1, afterBytes: null, textDiff: true },
      ],
    }),
  );
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="刷新改动"]')!.click());
  await settle();
  expect(host.querySelector('[title="gone.log"]')).not.toBeNull();
  expect(onOpen).toHaveBeenCalledTimes(1);

  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <ReviewTab groupId="primary" tabId={tabId} />
      </QueryClientProvider>,
    ),
  );
  await settle();
  expect(api.readUncommittedFileChange).toHaveBeenCalledExactlyOnceWith({
    projectId,
    path: 'src/app.ts',
  });
});
