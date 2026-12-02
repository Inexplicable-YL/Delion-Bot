import { isolateHistory } from '@codemirror/commands';
import { getChunks, getOriginalDoc, mergeViewSiblings, type Chunk } from '@codemirror/merge';
import { RangeSet, type ChangeSpec, type EditorState, type Text } from '@codemirror/state';
import { EditorView, gutter, GutterMarker } from '@codemirror/view';

function originalOf(view: EditorView): Text {
  return mergeViewSiblings(view)?.a.state.doc ?? getOriginalDoc(view.state);
}

function chunkRevert(chunk: Chunk, original: Text, state: EditorState): ChangeSpec {
  let insert = original.sliceString(
    chunk.fromA,
    Math.max(chunk.fromA, chunk.toA - 1),
    state.lineBreak,
  );
  if (chunk.fromA !== chunk.toA && chunk.toB <= state.doc.length) insert += state.lineBreak;
  return { from: chunk.fromB, to: Math.min(state.doc.length, chunk.toB), insert };
}

function selectedChanges(state: EditorState, chunks: readonly Chunk[]) {
  const ranges = state.selection.ranges.filter((range) => !range.empty);
  return chunks.flatMap((chunk) =>
    chunk.changes
      .map((change) => ({
        chunk,
        fromA: chunk.fromA + change.fromA,
        toA: chunk.fromA + change.toA,
        from: chunk.fromB + change.fromB,
        to: Math.min(state.doc.length, chunk.fromB + change.toB),
      }))
      .filter(({ from, to }) => ranges.some((range) => from < range.to && range.from < to)),
  );
}

function revert(view: EditorView, changes: ChangeSpec[]) {
  if (!changes.length) return;
  view.dispatch({ changes, userEvent: 'revert', annotations: isolateHistory.of('full') });
}

const revertIcon = 'M9 15 3 9m0 0 6-6M3 9h12a6 6 0 0 1 0 12h-3';

class RevertMarker extends GutterMarker {
  constructor(
    private readonly selection: boolean,
    private readonly at: number,
  ) {
    super();
  }

  override eq(other: RevertMarker) {
    return other.selection === this.selection && other.at === this.at;
  }

  override toDOM(view: EditorView) {
    const label = this.selection ? '还原所选更改' : '还原更改';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'cm-revertButton';
    button.title = label;
    button.setAttribute('aria-label', label);
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    path.setAttribute('d', revertIcon);
    svg.append(path);
    button.append(svg);
    button.onmousedown = (event) => event.preventDefault();
    button.onclick = (event) => {
      event.preventDefault();
      const { state } = view;
      const chunks = getChunks(state)?.chunks ?? [];
      const original = originalOf(view);
      if (this.selection)
        revert(
          view,
          selectedChanges(state, chunks).map(({ from, to, fromA, toA }) => ({
            from,
            to,
            insert: original.sliceString(fromA, Math.min(toA, original.length), state.lineBreak),
          })),
        );
      else {
        const chunk = chunks.find((candidate) => candidate.fromB === this.at);
        if (chunk) revert(view, [chunkRevert(chunk, original, state)]);
      }
    };
    return button;
  }
}

const spacer = new RevertMarker(false, -1);

export const revertGutter = [
  gutter({
    class: 'cm-revertGutter',
    markers: ({ state }) => {
      const chunks = getChunks(state)?.chunks ?? [];
      const selected = new Set(selectedChanges(state, chunks).map(({ chunk }) => chunk));
      const lineStart = (position: number) =>
        state.doc.lineAt(Math.min(position, state.doc.length)).from;
      const markers = chunks
        .filter((chunk) => !selected.has(chunk))
        .map((chunk) => new RevertMarker(false, chunk.fromB).range(lineStart(chunk.fromB)));
      if (selected.size)
        markers.push(new RevertMarker(true, -1).range(lineStart(state.selection.main.head)));
      return RangeSet.of(markers, true);
    },
    initialSpacer: () => spacer,
  }),
  EditorView.theme({
    '.cm-revertGutter .cm-gutterElement': { display: 'flex', alignItems: 'center' },
    '.cm-revertButton': {
      display: 'grid',
      placeItems: 'center',
      width: '1.25rem',
      height: '1.25rem',
      padding: '0',
      border: '0',
      borderRadius: 'var(--radius-control)',
      color: 'var(--ink-2)',
      background: 'transparent',
      cursor: 'pointer',
    },
    '.cm-revertButton:hover': { color: 'var(--ink)', background: 'var(--hover)' },
    '.cm-revertButton:focus-visible': { outline: '2px solid var(--accent-ink)' },
    '.cm-revertButton svg': {
      width: '1rem',
      height: '1rem',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: '1.5',
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    },
  }),
];
