// @vitest-environment jsdom
import type { EditorView } from '@codemirror/view';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MergeDiff } from '../../../../../src/modules/review/view/diff/MergeDiff';

const host = document.createElement('div');
const editorRef: { current: EditorView | null } = { current: null };
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Range.prototype.getClientRects ??= () => Object.assign([], { item: () => null });
  Range.prototype.getBoundingClientRect ??= () => new DOMRect();
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const render = (
  props: Pick<Parameters<typeof MergeDiff>[0], 'before' | 'after' | 'find' | 'onChange'>,
) =>
  act(async () =>
    root.render(
      <MergeDiff
        path="fixture"
        split={false}
        editable
        onState={() => {}}
        editorRef={editorRef}
        scrollbarsRef={{ current: null }}
        {...props}
      />,
    ),
  );

it('keeps CRLF lines separate when synchronizing a shared file draft', async () => {
  const onChange = vi.fn();
  const before = 'old\r\nend';
  await render({ before, after: 'new\r\nend', find: null, onChange });
  await render({ before, after: 'new\r\ninserted\r\nend', find: null, onChange });
  const view = editorRef.current!;
  expect(view.state.doc.lines).toBe(3);
  expect(onChange).not.toHaveBeenCalled();
  await act(async () => view.dispatch({ changes: { from: 0, to: 3, insert: 'edited' } }));
  expect(onChange).toHaveBeenLastCalledWith('edited\r\ninserted\r\nend');
});

it('reveals a search match inside folded context', async () => {
  const before = 'first\na\nb\nc\nd\nlast';
  const after = before.replace('last', 'changed');
  await render({ before, after, find: null });
  expect(host.querySelector('.cm-foldedLines')).not.toBeNull();
  await render({
    before,
    after,
    find: { matches: [{ from: 0, to: 5 }], invalid: false, current: 0, reveal: 1 },
  });
  expect(host.querySelector('.cm-find-current')?.textContent).toBe('first');
});
