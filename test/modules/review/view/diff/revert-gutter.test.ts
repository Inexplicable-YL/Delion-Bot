// @vitest-environment jsdom
import { history, undo } from '@codemirror/commands';
import { unifiedMergeView } from '@codemirror/merge';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, expect, it } from 'vitest';
import { revertGutter } from '../../../../../src/modules/review/view/diff/revert-gutter';

let view: EditorView | undefined;

afterEach(() => view?.destroy());

function mount(original: string, doc: string, selection?: { anchor: number; head: number }) {
  view = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc,
      selection,
      extensions: [history(), unifiedMergeView({ original, mergeControls: false }), revertGutter],
    }),
  });
  return view;
}

const buttons = (editor: EditorView) =>
  [...editor.dom.querySelectorAll<HTMLButtonElement>('.cm-revertButton')].filter(
    (button) => !button.closest<HTMLElement>('.cm-gutterElement')!.style.visibility,
  );

it('reverts one changed block as a single undoable step', () => {
  const editor = mount('a\nb\nc\nd\ne\nf\ng\n', 'a\nB\nc\nd\ne\nF\ng\n');
  const [first] = buttons(editor);
  expect(first?.getAttribute('aria-label')).toBe('还原更改');
  first!.click();
  expect(editor.state.doc.toString()).toBe('a\nb\nc\nd\ne\nF\ng\n');
  undo(editor);
  expect(editor.state.doc.toString()).toBe('a\nB\nc\nd\ne\nF\ng\n');
});

it('reverts only the changes inside the selection', () => {
  const doc = 'let one = 1;\nlet TWO = 2;\nlet THREE = 3;\n';
  const two = doc.indexOf('TWO');
  const editor = mount('let one = 1;\nlet two = 2;\nlet three = 3;\n', doc, {
    anchor: two,
    head: two + 3,
  });
  const selected = buttons(editor).filter(
    (button) => button.getAttribute('aria-label') === '还原所选更改',
  );
  expect(selected).toHaveLength(1);
  selected[0]!.click();
  expect(editor.state.doc.toString()).toBe('let one = 1;\nlet two = 2;\nlet THREE = 3;\n');
});
