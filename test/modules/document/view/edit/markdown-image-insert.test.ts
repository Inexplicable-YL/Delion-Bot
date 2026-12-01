// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { markdown } from '@codemirror/lang-markdown';
import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { markdownImageInsert } from '../../../../../src/modules/document/view/edit/markdown-image-insert';

let view: EditorView | null = null;

afterEach(() => {
  view?.destroy();
  view = null;
});

it('粘贴图片：落盘后在光标处插入相对路径引用，其余正文不动', async () => {
  const save = vi.fn(async () => 'assets/截图 1.png');
  const state = EditorState.create({
    doc: '前\n后',
    selection: EditorSelection.cursor(2),
    extensions: [markdown(), markdownImageInsert(save, () => {})],
  });
  view = new EditorView({ state, parent: document.body });
  const file = new File([new Uint8Array([1])], '截图 1.png', { type: 'image/png' });
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: { files: [file] } });
  view.contentDOM.dispatchEvent(event);
  await vi.waitFor(() => expect(view!.state.sliceDoc()).toContain('!['));
  expect(save).toHaveBeenCalledWith(file);
  expect(event.defaultPrevented).toBe(true);
  expect(view.state.sliceDoc()).toBe('前\n![截图 1.png](assets/%E6%88%AA%E5%9B%BE%201.png)后');
});
