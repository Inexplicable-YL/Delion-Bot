// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DocumentContent, TabId } from '../../../../src/modules/workspace/contract';

const { read, delion } = vi.hoisted(() => {
  const read = vi.fn<(id: string) => Promise<DocumentContent>>();
  const delion = {
    bridge: {
      invoke: (channel: string, input: never) => {
        if (channel === 'workspace:read') return read(input);
        return Promise.resolve(channel === 'workspace:saveNote' ? 'r2' : null);
      },
      subscribe: () => () => {},
    },
  } as unknown as NonNullable<typeof window.delionBot>;
  window.delionBot = delion;
  return { read, delion };
});

import { NoteDraftSourceProvider } from '../../../../src/modules/note/view/DraftSource';
import { useNoteDrafts } from '../../../../src/modules/note/view/drafts';
import { NoteTab } from '../../../../src/modules/note/view/NoteTab';
import { useNoteViewMemory } from '../../../../src/modules/note/view/view-memory';

const source = {
  resolveImage: (_entryId: string, src: string) => src,
  acquire: (entryId: string, force?: boolean) => useNoteDrafts.getState().acquire(entryId, force),
  edit: (entryId: string, text: string) => useNoteDrafts.getState().edit(entryId, text),
  save: (entryId: string) => useNoteDrafts.getState().save(entryId),
  release: (entryId: string) => useNoteDrafts.getState().release(entryId),
};

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Range.prototype.getClientRects ??= () => Object.assign([], { item: () => null });
  Range.prototype.getBoundingClientRect ??= () => new DOMRect();
  read.mockResolvedValue({ title: 'a.ts', format: 'text', text: 'hello', revision: 'r1' });
  window.delionBot = delion;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  delete window.delionBot;
  useNoteDrafts.setState({ drafts: {}, refcounts: {}, loading: {} });
  useNoteViewMemory.setState({ modes: {}, scrolls: {} });
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const renderTab = (path = '/repo/a.ts') =>
  act(async () =>
    root.render(
      <NoteDraftSourceProvider source={source}>
        <NoteTab groupId="primary" tabId={`note:${path}` as TabId} />
      </NoteDraftSourceProvider>,
    ),
  );

const editor = () => EditorView.findFromDOM(host.querySelector<HTMLElement>('.cm-editor')!)!;

it('载入草稿后重新渲染不会释放并重新读取文件', async () => {
  await renderTab();

  expect(editor().state.sliceDoc()).toBe('hello');
  expect(read).toHaveBeenCalledOnce();
});

it('代码文件可从顶部工具栏复制当前全文、撤销和重做', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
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
  await import('../../../../src/modules/preview/view/MarkdownPreview');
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

it('edits rendered text directly and uses the existing selection toolbar', async () => {
  read.mockResolvedValue({
    title: 'guide.md',
    format: 'markdown',
    text: '# Guide\r\n\r\nHello **world**.\r\n\r\n## Tail\r\n',
    revision: 'r1',
  });
  await import('../../../../src/modules/preview/view/MarkdownPreview');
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
  expect(useNoteDrafts.getState().drafts['/repo/guide.md']?.text).toBe(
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
  await import('../../../../src/modules/preview/view/MarkdownPreview');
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
  expect(useNoteDrafts.getState().drafts[path]?.text).toBe(`${introduction}1. 已有粗体 和正文\n`);
  expect(bold.getAttribute('aria-pressed')).toBe('false');
});

it('preserves typed spaces and commits IME text at the preview caret', async () => {
  read.mockResolvedValue({ title: 'guide.md', format: 'markdown', text: 'Hello', revision: 'r1' });
  await import('../../../../src/modules/preview/view/MarkdownPreview');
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
  await import('../../../../src/modules/preview/view/MarkdownPreview');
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
  expect(useNoteDrafts.getState().drafts['/repo/guide.md']?.text).toBe('**BoX**xt');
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
  expect(useNoteDrafts.getState().drafts['/repo/guide.md']?.text).toBe('**B**\n\n**oX**xt');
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
  await import('../../../../src/modules/preview/view/MarkdownPreview');
  await renderTab('/repo/tasks.md');
  const checkboxes = () => [
    ...host.querySelectorAll<HTMLInputElement>('article input[type="checkbox"]'),
  ];
  expect(checkboxes().map((box) => box.checked)).toEqual([false, true]);
  await act(async () => checkboxes()[0]!.click());
  expect(checkboxes().map((box) => box.checked)).toEqual([true, true]);
  expect(useNoteDrafts.getState().drafts['/repo/tasks.md']?.text).toBe('- [x] Task\n- [X] Done\n');
});

it('空白 Markdown 标签页保持编辑状态', async () => {
  read.mockResolvedValue({ title: 'blank.md', format: 'markdown', text: '', revision: 'r1' });
  await renderTab('/repo/blank.md');
  await act(async () => editor().dispatch({ changes: { from: 0, insert: '# Draft' } }));
  expect(editor().state.sliceDoc()).toBe('# Draft');
});
