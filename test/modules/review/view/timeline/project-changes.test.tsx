// @vitest-environment jsdom
import { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { FileChangeDetail } from '../../../../../src/core/protocol/agent';
import type { UncommittedChanges } from '../../../../../src/core/protocol/changes';
import type { DocumentContent } from '../../../../../src/modules/workspace/contract';

const { api, delion } = vi.hoisted(() => {
  const api = {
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

vi.mock('../../../../../src/modules/review/view/diff/MergeDiff', () => ({
  MergeDiff: ({ after }: { after: string }) => <pre>{after}</pre>,
}));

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
  const shown = () => host.querySelector('pre')?.textContent;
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

it('非 Git 目录不读取文件详情', async () => {
  api.readUncommittedChanges.mockResolvedValue(
    summaryFixture({ available: false, reason: 'not-git', files: [] }),
  );
  await render();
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
