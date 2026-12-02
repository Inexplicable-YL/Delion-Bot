// @vitest-environment jsdom
import { history, undo } from '@codemirror/commands';
import { MergeView, unifiedMergeView } from '@codemirror/merge';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, expect, it } from 'vitest';
import {
  contextExpanded,
  diffGutter,
  toggleAllContext,
} from '../../../../../src/modules/review/view/diff/diff-gutter';

let view: EditorView | undefined;
let merge: MergeView | undefined;

afterEach(() => {
  view?.destroy();
  merge?.destroy();
  view = undefined;
  merge = undefined;
});

function mount(original: string, doc: string, selection?: { anchor: number; head: number }) {
  view = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc,
      selection,
      extensions: [
        history(),
        diffGutter({ editable: true, split: false }),
        unifiedMergeView({ original, mergeControls: false, gutter: false }),
      ],
    }),
  });
  return view;
}

const hunkButtons = (editor: EditorView) => [
  ...editor.dom.querySelectorAll<HTMLButtonElement>('.cm-hunkItem button'),
];

it('reverts one changed block as a single undoable step', () => {
  const editor = mount('a\nb\nc\nd\ne\nf\ng\n', 'a\nB\nc\nd\ne\nF\ng\n');
  const blocks = hunkButtons(editor);
  expect(blocks.map((button) => button.getAttribute('aria-label'))).toEqual(['还原块', '还原块']);
  blocks[0]!.click();
  expect(editor.state.doc.toString()).toBe('a\nb\nc\nd\ne\nF\ng\n');
  undo(editor);
  expect(editor.state.doc.toString()).toBe('a\nB\nc\nd\ne\nF\ng\n');
});

it('offers only a selection revert that restores the selected changes', () => {
  const doc = 'let one = 1;\nlet TWO = 2;\nlet THREE = 3;\n';
  const two = doc.indexOf('TWO');
  const editor = mount('let one = 1;\nlet two = 2;\nlet three = 3;\n', doc, {
    anchor: two,
    head: two + 3,
  });
  const [selection, ...rest] = hunkButtons(editor);
  expect(rest).toHaveLength(0);
  expect(selection!.getAttribute('aria-label')).toBe('还原所选内容');
  selection!.click();
  expect(editor.state.doc.toString()).toBe('let one = 1;\nlet two = 2;\nlet THREE = 3;\n');
});

it('collapses unchanged lines beyond three lines of context and expands them back', () => {
  const lines = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`);
  const editor = mount(
    `${lines.join('\n')}\n`,
    `${lines.map((line, index) => (index === 10 ? 'changed' : line)).join('\n')}\n`,
  );
  const folded = () =>
    [...editor.dom.querySelectorAll('.cm-foldedLines')].map((row) => row.textContent);
  expect(folded()).toEqual(['7 个隐藏的行', '6 个隐藏的行']);
  toggleAllContext(editor);
  expect(folded()).toEqual([]);
  expect(contextExpanded(editor.state)).toBe(true);
  toggleAllContext(editor);
  expect(folded()).toHaveLength(2);
});

it('toggles the clicked context region on both sides of a split diff', () => {
  const lines = Array.from({ length: 25 }, (_, index) => `line ${index + 1}`);
  const extensions = diffGutter({ editable: false, split: true });
  merge = new MergeView({
    a: { doc: lines.join('\n'), extensions },
    b: {
      doc: [...lines.slice(0, 10), 'inserted', ...lines.slice(10)].join('\n'),
      extensions,
    },
    parent: document.body,
  });
  const [left, right] = [merge.a, merge.b];
  const folded = (editor: EditorView) =>
    [...editor.dom.querySelectorAll('.cm-foldedLines')].map((row) => row.textContent);
  expect(folded(right)).toEqual(['7 个隐藏的行', '12 个隐藏的行']);
  right.dom.querySelectorAll<HTMLButtonElement>('.cm-foldButton')[1]!.click();
  expect(folded(left)).toEqual(['7 个隐藏的行']);
  expect(folded(right)).toEqual(['7 个隐藏的行']);
  left.dom.querySelectorAll<HTMLButtonElement>('.cm-foldButton')[1]!.click();
  expect(folded(left)).toEqual(['7 个隐藏的行', '12 个隐藏的行']);
  expect(folded(right)).toEqual(folded(left));

  const edited = right.state.doc.line(18);
  right.dispatch({ changes: { from: edited.from, to: edited.to, insert: 'changed' } });
  expect(folded(right)).toEqual(['7 个隐藏的行']);
  expect(folded(left)).toEqual(folded(right));
  right.dom.querySelectorAll<HTMLButtonElement>('.cm-foldButton')[1]!.click();
  expect(folded(right)).toEqual(['7 个隐藏的行', '5 个隐藏的行']);
  expect(folded(left)).toEqual(folded(right));
});

it('expands a single empty context line and lets it be collapsed again', () => {
  const editor = mount('\na\nb\nc\nd', '\na\nb\nc\nD');
  const fold = () => editor.dom.querySelector<HTMLElement>('.cm-foldedLines');
  expect(fold()).not.toBeNull();
  fold()!.click();
  expect(fold()).toBeNull();
  editor.dom.querySelector<HTMLButtonElement>('.cm-foldButton')!.click();
  expect(fold()).not.toBeNull();
});
