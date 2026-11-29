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

it('预览可就地编辑段落并保留其他块的源码', async () => {
  read.mockResolvedValue({
    title: 'guide.md',
    format: 'markdown',
    text: '# Guide\r\n\r\nHello **world**.\r\n\r\n## Tail\r\n',
    revision: 'r1',
  });
  await import('../../../../src/modules/preview/view/MarkdownPreview');
  await renderTab('/repo/guide.md');
  await act(async () =>
    host.querySelector('article p')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })),
  );
  expect(host.querySelector('article h1')?.textContent).toBe('Guide');
  expect(editor().state.sliceDoc()).toBe('Hello **world**.');
  await act(async () => editor().dispatch({ changes: { from: 0, to: 5, insert: 'Hi' } }));
  await act(async () =>
    [...host.querySelectorAll('button')].find((button) => button.textContent === '完成')!.click(),
  );
  expect(host.querySelector('article p strong')?.textContent).toBe('world');
  expect(host.querySelector('article p')?.textContent).toBe('Hi world.');
  expect(useNoteDrafts.getState().drafts['/repo/guide.md']?.text).toBe(
    '# Guide\r\n\r\nHi **world**.\r\n\r\n## Tail\r\n',
  );
  const toolbarButton = (label: string) =>
    host.querySelector<HTMLButtonElement>(`[role="toolbar"] button[aria-label="${label}"]`)!;
  await act(async () => toolbarButton('撤销').click());
  expect(host.querySelector('article p')?.textContent).toBe('Hello world.');
  await act(async () => toolbarButton('重做').click());
  expect(host.querySelector('article p')?.textContent).toBe('Hi world.');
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
