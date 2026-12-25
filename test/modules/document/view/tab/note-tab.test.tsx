// @vitest-environment jsdom
import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { EditorView } from '@codemirror/view';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DocumentContent } from '../../../../../src/modules/workspace/contract';
import { t } from '../../../../../src/core/protocol/i18n';
import { remoteNodeId } from '../../../../../src/core/protocol/remote';
import type { TabId } from '../../../../../src/core/protocol/workbench';

const { read, save, nisyro } = vi.hoisted(() => {
  const read = vi.fn<(id: string) => Promise<DocumentContent>>();
  const save = vi.fn<(input: { id: string; text: string; revision: string }) => Promise<string>>();
  const nisyro: NonNullable<typeof window.nisyro> = {
    platform: 'test',
    pathForFile: () => '',
    version: 'test',
    updatedOnLaunch: false,
    window: {
      minimize: () => {},
      toggleMaximize: () => {},
      close: () => {},
      quit: () => {},
      getState: async () => ({ maximized: false }),
      contentReady: () => {},
      reportError: () => {},
      onStateChange: () => () => {},
      onTrayAction: () => () => {},
    },
    trayMenu: { select: () => {}, dismiss: () => {}, resize: () => {} },
    bridge: {
      invoke: vi.fn((channel: string, input: never) => {
        if (channel === 'document:read') return read(input);
        if (channel === 'document:saveNote') return save(input);
        return Promise.resolve(null);
      }),
      subscribe: () => () => {},
    },
  };
  window.nisyro = nisyro;
  return { read, save, nisyro };
});

import {
  DocumentHostProvider,
  type DocumentHost,
} from '../../../../../src/modules/document/view/tab/DocumentHost';
import { useDocumentDrafts } from '../../../../../src/modules/document/view/edit/drafts';
import { EditorSurface } from '../../../../../src/modules/document/view/tab/EditorSurface';
import { ViewerSurface } from '../../../../../src/modules/document/view/tab/ViewerSurface';
import { DocumentTab } from '../../../../../src/modules/document/view/tab/DocumentTab';
import { useDocumentView } from '../../../../../src/modules/document/view/tab/view-state';

const documentHost: DocumentHost = {
  resolveImage: (_entryId: string, src: string) => src,
  acquire: (entryId, force, initialContent) =>
    useDocumentDrafts.getState().acquire(entryId, force, initialContent),
  edit: (entryId: string, text: string) => useDocumentDrafts.getState().edit(entryId, text),
  save: (entryId: string) => useDocumentDrafts.getState().save(entryId),
  release: (entryId: string) => useDocumentDrafts.getState().release(entryId),
  loadDocument: async () => {
    throw new Error('编辑器不使用 loadDocument');
  },
  navigate: () => false,
  openLink: () => {},
};

let host: HTMLDivElement;
let root: Root;
let client: QueryClient;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Range.prototype.getClientRects ??= () => Object.assign([], { item: () => null });
  Range.prototype.getBoundingClientRect ??= () => new DOMRect();
  read.mockResolvedValue({ title: 'a.ts', format: 'text', text: 'hello', revision: 'r1' });
  save.mockResolvedValue('r2');
  window.nisyro = nisyro;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  host.remove();
  delete window.nisyro;
  useDocumentDrafts.setState({ drafts: {}, refcounts: {}, loading: {} });
  useDocumentView.setState({ modes: {}, scrolls: {} });
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const renderTab = (path = '/repo/a.ts') =>
  act(async () =>
    root.render(
      <DocumentHostProvider host={documentHost}>
        <EditorSurface groupId="primary" tabId={`document:${path}` as TabId} />
      </DocumentHostProvider>,
    ),
  );

const clickFileAction = (label: string) =>
  act(async () => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click());

it('opens the local Markdown file with the default app alongside the export menu', async () => {
  read.mockResolvedValue({ title: 'guide.md', format: 'markdown', text: 'Hello' });
  await renderTab('/repo/guide.md');
  await clickFileAction(t('workspace.open_with_default_app'));
  expect(nisyro.bridge.invoke).toHaveBeenCalledWith('workspace:openFile', '/repo/guide.md');
});

it('routes open and download to the remote file in the viewer', async () => {
  const remote = { projectId: '12345678-1234-4123-8123-123456789abc', path: '/repo/data.bin' };
  await act(async () =>
    root.render(
      <DocumentHostProvider host={documentHost}>
        <ViewerSurface
          tabId={`document:${remoteNodeId(remote.projectId, remote.path)}`}
          groupId="primary"
          doc={{ content: { title: 'data.bin', format: 'binary' } }}
          onRefresh={vi.fn()}
        />
      </DocumentHostProvider>,
    ),
  );
  await clickFileAction(t('workspace.open_with_default_app'));
  expect(nisyro.bridge.invoke).toHaveBeenCalledWith('remotes:openFile', remote);
  await clickFileAction(t('document.download'));
  expect(nisyro.bridge.invoke).toHaveBeenCalledWith('remotes:downloadFile', remote);
});

const editor = () => EditorView.findFromDOM(host.querySelector<HTMLElement>('.cm-editor')!)!;

it('载入草稿后重新渲染不会释放并重新读取文件', async () => {
  await renderTab();

  expect(editor().state.sliceDoc()).toBe('hello');
  expect(read).toHaveBeenCalledOnce();
});

it.each(['StrictMode', 'offline'] as const)('opens a text document in %s', async (mode) => {
  const path = '/repo/initial.txt';
  const tab = (
    <QueryClientProvider client={client}>
      <DocumentHostProvider
        host={{
          ...documentHost,
          loadDocument: async () => ({ content: await read(path), watchesDisk: true }),
        }}
      >
        <DocumentTab tabId={`document:${path}`} groupId="primary" />
      </DocumentHostProvider>
    </QueryClientProvider>
  );
  if (mode === 'offline') onlineManager.setOnline(false);
  try {
    await act(async () =>
      root.render(mode === 'StrictMode' ? <StrictMode>{tab}</StrictMode> : tab),
    );
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(host.querySelector('.cm-content')?.textContent).toBe('hello');
    });
    expect(read).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.render(null));
    onlineManager.setOnline(true);
  }
});

it('保存冲突后仅在确认丢弃草稿时重新载入磁盘版本', async () => {
  await renderTab();
  save.mockRejectedValueOnce(new Error('文件已在外部修改，无法保存。你的草稿仍在。'));
  await act(async () => {
    editor().dispatch({ changes: { from: 5, insert: ' draft' } });
    await useDocumentDrafts.getState().save('/repo/a.ts');
  });
  read.mockResolvedValue({ title: 'a.ts', format: 'text', text: 'on disk', revision: 'r3' });
  const button = (container: ParentNode, label: string) =>
    [...container.querySelectorAll('button')].find((node) => node.textContent === label)!;
  const open = () =>
    act(async () => button(host.querySelector('[role="alert"]')!, '重新载入磁盘版本').click());
  await open();
  await act(async () => button(document, '取消').click());
  expect(editor().state.sliceDoc()).toBe('hello draft');
  expect(read).toHaveBeenCalledOnce();

  await open();
  await act(async () => button(document, '丢弃草稿并重新载入').click());
  expect(editor().state.sliceDoc()).toBe('on disk');
  expect(useDocumentDrafts.getState().drafts['/repo/a.ts']).toMatchObject({
    saved: 'on disk',
    content: { revision: 'r3' },
    error: null,
  });
});

it('代码文件可从顶部工具栏复制当前全文、撤销和重做', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  await renderTab();
  const button = (label: string) =>
    host.querySelector<HTMLButtonElement>(`[role="toolbar"] button[aria-label="${label}"]`)!;
  const undo = button('撤销');
  const redo = button('重做');
  expect(undo.disabled).toBe(true);
  expect(redo.disabled).toBe(true);

  await act(async () => editor().dispatch({ changes: { from: 5, insert: '!' } }));
  await act(async () => button('复制全文').click());
  expect(writeText).toHaveBeenCalledWith('hello!');

  await act(async () => undo.click());
  expect(editor().state.sliceDoc()).toBe('hello');
  await act(async () => redo.click());
  expect(editor().state.sliceDoc()).toBe('hello!');
  expect(redo.disabled).toBe(true);
});

it('Markdown 标签页可预览当前文档并返回编辑', async () => {
  read.mockResolvedValue({
    title: 'guide.md',
    format: 'markdown',
    text: '# Guide\n\n| Name |\n| --- |\n| Map |',
    revision: 'r1',
  });
  await import('../../../../../src/modules/document/view/render/MarkdownPreview');
  await renderTab('/repo/guide.md');
  expect(host.querySelector('article h1')?.textContent).toBe('Guide');
  expect(host.querySelector('article table td')?.textContent).toBe('Map');

  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="源码模式"]')!.click(),
  );
  expect(editor().state.sliceDoc()).toBe('# Guide\n\n| Name |\n| --- |\n| Map |');
  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="预览 Markdown"]')!.click(),
  );
  expect(host.querySelector('article h1')?.textContent).toBe('Guide');
  expect(read).toHaveBeenCalledOnce();
});

it('edits and saves HTML source in the document tab and previews the current draft safely', async () => {
  const path = '/repo/report.html';
  const text = '<p>Report</p><script>untrusted()</script>';
  read.mockResolvedValue({ title: 'report.html', format: 'html', text, revision: 'r1' });
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <DocumentHostProvider
          host={{
            ...documentHost,
            loadDocument: async () => ({ content: await read(path), watchesDisk: true }),
          }}
        >
          <DocumentTab tabId={`document:${path}`} groupId="primary" />
        </DocumentHostProvider>
      </QueryClientProvider>,
    ),
  );
  const preview = () => host.querySelector('iframe')?.getAttribute('srcdoc');
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(preview()).toContain('<p>Report</p>');
  });
  expect(preview()).not.toContain('untrusted()');
  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="源码模式"]')!.click(),
  );
  expect(editor().state.sliceDoc()).toBe(text);
  const updated = text.replace('Report', 'Updated');
  await act(async () => {
    editor().dispatch({ changes: { from: 3, to: 9, insert: 'Updated' } });
    await useDocumentDrafts.getState().save(path);
  });
  expect(save).toHaveBeenCalledWith({ id: path, text: updated, revision: 'r1' });
  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="返回安全预览"]')!.click(),
  );
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(preview()).toContain('<p>Updated</p>');
  });
  expect(preview()).not.toContain('untrusted()');
  expect(read).toHaveBeenCalledOnce();
});

it.each([
  ['Makefile', 'text'],
  ['guide.md', 'markdown'],
] as const)('quotes the selected source and its line numbers in %s', async (name, format) => {
  const path = `/repo/quote-test/${name}`;
  read.mockResolvedValue({
    title: name,
    format,
    text: 'intro\r\n  selected\r\nnext',
    revision: 'r1',
  });
  useDocumentView.setState({ modes: { [path]: 'source' } });
  const quote = vi.fn();
  const Chat: NonNullable<DocumentHost['Chat']> = ({ children }) => children(quote);
  await act(async () =>
    root.render(
      <DocumentHostProvider host={{ ...documentHost, Chat }}>
        <EditorSurface tabId={`document:${path}`} groupId="primary" />
      </DocumentHostProvider>,
    ),
  );
  await act(async () => {
    editor().focus();
    const { doc } = editor().state;
    editor().dispatch({ selection: { anchor: doc.line(2).from, head: doc.length } });
  });
  const request = Array.from(document.querySelectorAll('button')).find(
    (button) => button.textContent === '提出修改请求',
  );
  await act(async () => request!.click());
  expect(quote).toHaveBeenCalledWith({
    quote: 'selected\r\nnext',
    comment: '',
    file: { path, startLine: 2, endLine: 3 },
  });
});

it('edits rendered text directly and uses the existing selection toolbar', async () => {
  read.mockResolvedValue({
    title: 'guide.md',
    format: 'markdown',
    text: '# Guide\r\n\r\nHello **world**.\r\n\r\n## Tail\r\n',
    revision: 'r1',
  });
  await import('../../../../../src/modules/document/view/render/MarkdownPreview');
  await renderTab('/repo/guide.md');
  const article = host.querySelector('article')!;
  const select = (node: Node, start: number, end = start) =>
    act(async () => {
      document.getSelection()!.setBaseAndExtent(node, start, node, end);
      document.dispatchEvent(new Event('selectionchange'));
    });
  const input = (inputType: string, data?: string) =>
    act(async () => {
      article.dispatchEvent(
        new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType, data }),
      );
    });
  expect(article.getAttribute('contenteditable')).toBe('true');
  await select(article.querySelector('strong')!.firstChild!, 5);
  await input('insertText', '!');
  expect(article.querySelector('strong')?.textContent).toBe('world!');
  expect(article.querySelector('p')?.textContent).toBe('Hello world!.');
  expect(useDocumentDrafts.getState().drafts['/repo/guide.md']?.text).toBe(
    '# Guide\r\n\r\nHello **world!**.\r\n\r\n## Tail\r\n',
  );

  await select(article.querySelector('p')!.firstChild!, 0, 5);
  const bold = host.ownerDocument.querySelector<HTMLButtonElement>(
    '[aria-label="文本格式"] button[aria-label="粗体"]',
  )!;
  expect(bold).not.toBeNull();
  await act(async () => bold.click());
  expect(article.querySelector('p strong')?.textContent).toBe('Hello');
  expect(bold.getAttribute('aria-pressed')).toBe('true');
  await act(async () => bold.click());
  expect(article.querySelector('p strong')?.textContent).toBe('world!');
  expect(bold.getAttribute('aria-pressed')).toBe('false');
  await act(async () => bold.click());
  expect(article.querySelector('p strong')?.textContent).toBe('Hello');
  expect(host.querySelector('.cm-editor')).toBeNull();
  const toolbarButton = (label: string) =>
    host.querySelector<HTMLButtonElement>(`[role="toolbar"] button[aria-label="${label}"]`)!;
  await act(async () => toolbarButton('撤销').click());
  expect(article.querySelector('p strong')?.textContent).toBe('world!');
  await act(async () => toolbarButton('重做').click());
  expect(article.querySelector('p strong')?.textContent).toBe('Hello');
});

it('recognizes and removes existing bold far into a Markdown document', async () => {
  const introduction = 'Earlier paragraph.\n\n'.repeat(300);
  const path = '/repo/guide.md';
  read.mockResolvedValue({
    title: 'guide.md',
    format: 'markdown',
    text: `${introduction}1. **已有粗体** 和正文\n`,
    revision: 'r1',
  });
  await import('../../../../../src/modules/document/view/render/MarkdownPreview');
  await renderTab(path);
  const strong = host.querySelector('article strong')!;
  await act(async () => {
    document.getSelection()!.setBaseAndExtent(strong.firstChild!, 0, strong.firstChild!, 4);
    document.dispatchEvent(new Event('selectionchange'));
  });
  const bold = document.querySelector<HTMLButtonElement>(
    '[aria-label="文本格式"] button[aria-label="粗体"]',
  )!;
  expect(bold.getAttribute('aria-pressed')).toBe('true');
  await act(async () => bold.click());
  expect(host.querySelector('article strong')).toBeNull();
  expect(useDocumentDrafts.getState().drafts[path]?.text).toBe(
    `${introduction}1. 已有粗体 和正文\n`,
  );
  expect(bold.getAttribute('aria-pressed')).toBe('false');
});

it('toggles a mixed preview selection while retaining its other formatting and selection', async () => {
  const path = '/repo/mixed.md';
  read.mockResolvedValue({
    title: 'mixed.md',
    format: 'markdown',
    text: '*前面 **已有粗体** 后面*',
    revision: 'r1',
  });
  await import('../../../../../src/modules/document/view/render/MarkdownPreview');
  await renderTab(path);
  const preview = host.querySelector('article em')!;
  await act(async () => {
    document.getSelection()!.setBaseAndExtent(preview.firstChild!, 0, preview.lastChild!, 3);
    document.dispatchEvent(new Event('selectionchange'));
  });
  const bold = document.querySelector<HTMLButtonElement>(
    '[aria-label="文本格式"] button[aria-label="粗体"]',
  )!;
  expect(bold.getAttribute('aria-pressed')).toBe('false');
  await act(async () => bold.click());
  expect(bold.getAttribute('aria-pressed')).toBe('true');
  expect(document.getSelection()?.toString()).toBe('前面 已有粗体 后面');
  await act(async () => bold.click());
  expect(bold.getAttribute('aria-pressed')).toBe('false');
  expect(useDocumentDrafts.getState().drafts[path]?.text).toBe('*前面 已有粗体 后面*');
});

it('repeatedly toggles a selection ending inside an existing bold span', async () => {
  const path = '/repo/mixed.md';
  read.mockResolvedValue({
    title: 'mixed.md',
    format: 'markdown',
    text: 'foo **bar** baz',
    revision: 'r1',
  });
  await import('../../../../../src/modules/document/view/render/MarkdownPreview');
  await renderTab(path);
  const paragraph = host.querySelector('article p')!;
  await act(async () => {
    document
      .getSelection()!
      .setBaseAndExtent(
        paragraph.firstChild!,
        0,
        paragraph.querySelector('strong')!.firstChild!,
        1,
      );
    document.dispatchEvent(new Event('selectionchange'));
  });
  for (let cycle = 0; cycle < 4; cycle++) {
    const bold = document.querySelector<HTMLButtonElement>(
      '[aria-label="文本格式"] button[aria-label="粗体"]',
    )!;
    await act(async () => bold.click());
    expect(paragraph.textContent).toBe('foo bar baz');
    expect(document.getSelection()?.toString()).toBe('foo b');
    expect(useDocumentDrafts.getState().drafts[path]?.text).toBe(
      cycle % 2 === 0 ? '**foo bar** baz' : 'foo b**ar** baz',
    );
  }
});

it('adds a link after focus moves from the preview selection to the address input', async () => {
  const path = '/repo/links.md';
  read.mockResolvedValue({
    title: 'links.md',
    format: 'markdown',
    text: '访问 官网 后继续。',
    revision: 'r1',
  });
  await import('../../../../../src/modules/document/view/render/MarkdownPreview');
  await renderTab(path);
  const text = host.querySelector('article p')!.firstChild!;
  await act(async () => {
    document.getSelection()!.setBaseAndExtent(text, 3, text, 5);
    document.dispatchEvent(new Event('selectionchange'));
  });
  await act(async () =>
    document.querySelector<HTMLButtonElement>('button[aria-label="添加链接"]')!.click(),
  );
  const input = document.querySelector<HTMLInputElement>('input[aria-label="链接地址"]')!;
  expect(document.activeElement).toBe(input);
  await act(async () => {
    document.getSelection()!.removeAllRanges();
    document.dispatchEvent(new Event('selectionchange'));
  });
  expect(input.isConnected).toBe(true);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      input,
      'https://example.com',
    );
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () =>
    input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  expect(host.querySelector('article a')?.getAttribute('href')).toBe('https://example.com');
  expect(useDocumentDrafts.getState().drafts[path]?.text).toBe(
    '访问 [官网](https://example.com) 后继续。',
  );
  await act(async () =>
    document.querySelector<HTMLButtonElement>('button[aria-label="取消链接"]')!.click(),
  );
  expect(host.querySelector('article a')).toBeNull();
  expect(useDocumentDrafts.getState().drafts[path]?.text).toBe('访问 官网 后继续。');
});

it('renders italicized Chinese text and keeps the formatting control active', async () => {
  const path = '/repo/italic.md';
  read.mockResolvedValue({
    title: 'italic.md',
    format: 'markdown',
    text: '中文 斜体 示例',
    revision: 'r1',
  });
  await import('../../../../../src/modules/document/view/render/MarkdownPreview');
  await renderTab(path);
  const text = host.querySelector('article p')!.firstChild!;
  await act(async () => {
    document.getSelection()!.setBaseAndExtent(text, 3, text, 5);
    document.dispatchEvent(new Event('selectionchange'));
  });
  const italic = document.querySelector<HTMLButtonElement>('button[aria-label="斜体"]')!;
  await act(async () => italic.click());
  expect(host.querySelector('article em')?.textContent).toBe('斜体');
  expect(italic.getAttribute('aria-pressed')).toBe('true');
  expect(useDocumentDrafts.getState().drafts[path]?.text).toBe('中文 *斜体* 示例');
});

it('preserves typed spaces and commits IME text at the preview caret', async () => {
  read.mockResolvedValue({ title: 'guide.md', format: 'markdown', text: 'Hello', revision: 'r1' });
  await import('../../../../../src/modules/document/view/render/MarkdownPreview');
  await renderTab('/repo/guide.md');
  const article = host.querySelector('article')!;
  await act(async () => {
    document.getSelection()!.collapse(article.querySelector('p')!.firstChild, 5);
    article.dispatchEvent(
      new InputEvent('beforeinput', {
        bubbles: true,
        cancelable: true,
        inputType: 'insertText',
        data: ' ',
      }),
    );
  });
  await act(async () => {
    article.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    article.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '世界' }));
  });
  expect(article.querySelector('p')?.textContent).toBe('Hello 世界');
});

it('preserves inline formatting when replacing a selection that crosses it', async () => {
  read.mockResolvedValue({
    title: 'guide.md',
    format: 'markdown',
    text: '**Bold** text',
    revision: 'r1',
  });
  await import('../../../../../src/modules/document/view/render/MarkdownPreview');
  await renderTab('/repo/guide.md');
  const article = host.querySelector('article')!;
  const paragraph = article.querySelector('p')!;
  await act(async () => {
    document
      .getSelection()!
      .setBaseAndExtent(paragraph.querySelector('strong')!.firstChild!, 2, paragraph.lastChild!, 3);
    article.dispatchEvent(
      new InputEvent('beforeinput', {
        bubbles: true,
        cancelable: true,
        inputType: 'insertText',
        data: 'X',
      }),
    );
  });
  expect(useDocumentDrafts.getState().drafts['/repo/guide.md']?.text).toBe('**BoX**xt');
  expect(article.querySelector('strong')?.textContent).toBe('BoX');
  expect(article.querySelector('p')?.textContent).toBe('BoXxt');
  await act(async () => {
    document.getSelection()!.collapse(article.querySelector('strong')!.firstChild, 1);
    article.dispatchEvent(
      new InputEvent('beforeinput', {
        bubbles: true,
        cancelable: true,
        inputType: 'insertParagraph',
      }),
    );
  });
  expect(useDocumentDrafts.getState().drafts['/repo/guide.md']?.text).toBe('**B**\n\n**oX**xt');
  expect([...article.querySelectorAll('p strong')].map((node) => node.textContent)).toEqual([
    'B',
    'oX',
  ]);
});

it('预览中直接勾选待办并保留原来的 Markdown 文本', async () => {
  read.mockResolvedValue({
    title: 'tasks.md',
    format: 'markdown',
    text: '- [ ] Task\n- [X] Done\n',
    revision: 'r1',
  });
  await import('../../../../../src/modules/document/view/render/MarkdownPreview');
  await renderTab('/repo/tasks.md');
  const checkboxes = () => [
    ...host.querySelectorAll<HTMLInputElement>('article input[type="checkbox"]'),
  ];
  expect(checkboxes().map((box) => box.checked)).toEqual([false, true]);
  await act(async () => checkboxes()[0]!.click());
  expect(checkboxes().map((box) => box.checked)).toEqual([true, true]);
  expect(useDocumentDrafts.getState().drafts['/repo/tasks.md']?.text).toBe(
    '- [x] Task\n- [X] Done\n',
  );
});

it('空白 Markdown 标签页保持编辑状态', async () => {
  read.mockResolvedValue({ title: 'blank.md', format: 'markdown', text: '', revision: 'r1' });
  await renderTab('/repo/blank.md');
  await act(async () => editor().dispatch({ changes: { from: 0, insert: '# Draft' } }));
  expect(editor().state.sliceDoc()).toBe('# Draft');
});
