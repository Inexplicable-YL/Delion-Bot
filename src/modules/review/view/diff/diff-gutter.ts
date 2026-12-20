import { t as i18nT } from '../../../../core/protocol/i18n';
import { isolateHistory } from '@codemirror/commands';
import { getChunks, getOriginalDoc, mergeViewSiblings, type Chunk } from '@codemirror/merge';
import {
  RangeSet,
  StateEffect,
  type Range,
  StateField,
  type ChangeSpec,
  type EditorState,
  type Text,
} from '@codemirror/state';
import {
  BlockType,
  Decoration,
  EditorView,
  gutter,
  GutterMarker,
  gutterLineClass,
  gutterWidgetClass,
  lineNumberWidgetMarker,
  ViewPlugin,
  WidgetType,
  type BlockInfo,
  type DecorationSet,
} from '@codemirror/view';
import { codeLayout } from '../../../document/view';

const CONTEXT_LINES = 3;
const svgNamespace = 'http://www.w3.org/2000/svg';
const icons = {
  arrowRight: 'M13.5 4.5 21 12m0 0-7.5 7.5M21 12H3',
  discard: 'M9 15 3 9m0 0 6-6M3 9h12a6 6 0 0 1 0 12h-3',
  expand: 'M8.25 15 12 18.75 15.75 15m-7.5-6L12 5.25 15.75 9',
  collapse: 'M8.25 4.5 12 8.25 15.75 4.5m-7.5 15L12 15.75l3.75 3.75',
};

function iconButton(className: string, label: string, icon: keyof typeof icons) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.title = label;
  button.setAttribute('aria-label', label);
  const svg = document.createElementNS(svgNamespace, 'svg');
  const path = document.createElementNS(svgNamespace, 'path');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', icons[icon]);
  svg.append(path);
  button.append(svg);
  button.onmousedown = (event) => event.preventDefault();
  return button;
}

type Region = { index: number; from: number; to: number; lines: number };

function regionsOf(state: EditorState): Region[] {
  const info = getChunks(state);
  if (!info?.chunks.length) return [];
  const original = info.side === 'a';
  const { doc } = state;
  const regions: Region[] = [];
  let previousEnd = 0;
  for (let index = 0; index <= info.chunks.length; index++) {
    const chunk = info.chunks[index];
    const from = chunk && (original ? chunk.fromA : chunk.fromB);
    const to = chunk && (original ? chunk.toA : chunk.toB);
    const nextStart =
      from === undefined ? doc.lines + 1 : doc.lineAt(Math.min(from, doc.length)).number;
    const first = previousEnd + 1 + (index > 0 ? CONTEXT_LINES : 0);
    const last = nextStart - 1 - (chunk ? CONTEXT_LINES : 0);
    const trailingBlank = !chunk && last === doc.lines && doc.line(last).length === 0 ? 1 : 0;
    if (last - trailingBlank >= first)
      regions.push({
        index,
        from: doc.line(first).from,
        to: doc.line(last).to,
        lines: last - first + 1 - trailingBlank,
      });
    if (from !== undefined && to !== undefined)
      previousEnd = to > from ? doc.lineAt(Math.min(to - 1, doc.length)).number : nextStart - 1;
  }
  return regions;
}

class FoldWidget extends WidgetType {
  constructor(readonly lines: number) {
    super();
  }

  override eq(other: FoldWidget) {
    return other.lines === this.lines;
  }

  override toDOM(view: EditorView) {
    const row = document.createElement('div');
    row.className = 'cm-foldedLines';
    row.textContent = i18nT('review.hidden_rows', { value0: this.lines });
    row.onclick = () => toggleContextAt(view, view.posAtDOM(row), true);
    return row;
  }

  override ignoreEvent(event: Event) {
    return event instanceof MouseEvent;
  }
}

const foldOf = (region: Region) =>
  Decoration.replace({ widget: new FoldWidget(region.lines), block: true }).range(
    region.from,
    region.to,
  );
const expandedLine = Decoration.line({ class: 'cm-expandedLine' });

type Folds = { collapsed: DecorationSet; expanded: Region[]; tint: DecorationSet };

const toggleRegion = StateEffect.define<{ index: number; expand: boolean }>();
const setAllRegions = StateEffect.define<boolean>();

function buildFolds(state: EditorState, collapsed: DecorationSet, expanded: Region[]): Folds {
  const tint = [];
  for (const { from, to } of expanded)
    for (let position = from; position <= to;) {
      const line = state.doc.lineAt(position);
      tint.push(expandedLine.range(line.from));
      position = line.to + 1;
    }
  return { collapsed, expanded, tint: Decoration.set(tint) };
}

function allFolds(state: EditorState, expand: boolean): Folds {
  const regions = regionsOf(state);
  return buildFolds(
    state,
    expand ? Decoration.none : Decoration.set(regions.map(foldOf)),
    expand ? regions : [],
  );
}

const folds = StateField.define<Folds>({
  create: (state) => allFolds(state, false),
  update(value, transaction) {
    const { state, startState } = transaction;
    const info = getChunks(state);
    const previous = getChunks(startState);
    if (info && !previous) return allFolds(state, false);
    const mapped = value.collapsed.map(transaction.changes);
    const toggle = transaction.effects.find((effect) => effect.is(toggleRegion));
    const all = transaction.effects.find((effect) => effect.is(setAllRegions));
    if (all?.is(setAllRegions)) return allFolds(state, all.value);
    if (info?.chunks === previous?.chunks && !toggle) {
      return transaction.docChanged
        ? { ...value, collapsed: mapped, tint: value.tint.map(transaction.changes) }
        : value;
    }
    const collapsed = [];
    const expanded = [];
    const fold = mapped.iter();
    for (const region of regionsOf(state)) {
      while (fold.value && fold.from < region.from) fold.next();
      const hidden =
        toggle?.is(toggleRegion) && toggle.value.index === region.index
          ? !toggle.value.expand
          : fold.value && fold.from === region.from && fold.to === region.to;
      if (hidden) collapsed.push(foldOf(region));
      else expanded.push(region);
    }
    return buildFolds(state, Decoration.set(collapsed), expanded);
  },
  provide: (field) => [
    EditorView.decorations.from(field, (value) => value.collapsed),
    EditorView.decorations.from(field, (value) => value.tint),
  ],
});

function dispatchToSides(view: EditorView, effect: StateEffect<unknown>) {
  const siblings = mergeViewSiblings(view);
  for (const target of siblings ? [siblings.a, siblings.b] : [view])
    target.dispatch({ effects: effect });
}

export function toggleContextAt(view: EditorView, position: number, expand: boolean) {
  const region = regionsOf(view.state).find(({ from, to }) => from <= position && position <= to);
  if (
    region &&
    view.state.field(folds).expanded.some(({ index }) => index === region.index) === expand
  )
    return;
  if (region) dispatchToSides(view, toggleRegion.of({ index: region.index, expand }));
}

export function contextExpanded(state: EditorState) {
  const { collapsed, expanded } = state.field(folds);
  return expanded.length > 0 && collapsed.size === 0;
}

export function toggleAllContext(view: EditorView) {
  dispatchToSides(view, setAllRegions.of(!contextExpanded(view.state)));
}

export const foldsChanged = (startState: EditorState, state: EditorState) =>
  startState.field(folds, false) !== state.field(folds, false);

class FoldMarker extends GutterMarker {
  constructor(
    private readonly from: number,
    private readonly lines: number | null,
  ) {
    super();
  }

  override eq(other: FoldMarker) {
    return other.from === this.from && other.lines === this.lines;
  }

  override toDOM(view: EditorView) {
    const button =
      this.lines === null
        ? iconButton('cm-foldButton', i18nT('review.collapse_this_unmodified_code'), 'collapse')
        : iconButton(
            'cm-foldButton',
            i18nT('review.expand_hidden_rows', { value0: this.lines }),
            'expand',
          );
    button.onclick = () => toggleContextAt(view, this.from, this.lines !== null);
    return button;
  }
}

const foldRow = new (class extends GutterMarker {
  override elementClass = 'cm-foldRow';
})();

class DeletedNumbers extends GutterMarker {
  override elementClass = 'cm-deletedNumbers';

  constructor(
    private readonly at: number,
    private readonly first: number,
    private readonly count: number,
  ) {
    super();
  }

  override eq(other: DeletedNumbers) {
    return other.at === this.at && other.first === this.first && other.count === this.count;
  }

  override toDOM() {
    const numbers = document.createElement('div');
    numbers.dataset.deletedAt = String(this.at);
    for (let index = 0; index < this.count; index++) {
      const number = numbers.appendChild(document.createElement('div'));
      number.className = 'cm-diffRemoved';
      number.textContent = String(this.first + index);
    }
    return numbers;
  }
}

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
  view.focus();
}

const textTop = (block: BlockInfo) =>
  Array.isArray(block.type)
    ? (block.type.find((part) => part.type === BlockType.Text)?.top ?? block.top)
    : block.top;

const widgetsBottom = (block: BlockInfo) =>
  Array.isArray(block.type)
    ? (block.type.findLast((part) => part.type === BlockType.WidgetBefore)?.bottom ?? block.top)
    : block.top;

type Hunk = { offset: number; height: number; current: boolean; chunkAt: number | null };

class HunkMarker extends GutterMarker {
  constructor(
    private readonly hunk: Hunk,
    private readonly split: boolean,
  ) {
    super();
  }

  override eq(other: HunkMarker) {
    const [a, b] = [this.hunk, other.hunk];
    return (
      a.offset === b.offset &&
      a.height === b.height &&
      a.current === b.current &&
      a.chunkAt === b.chunkAt
    );
  }

  override toDOM(view: EditorView) {
    const { offset, height, current, chunkAt } = this.hunk;
    const item = document.createElement('div');
    item.className = current ? 'cm-hunkItem cm-hunkItemCurrent' : 'cm-hunkItem';
    item.style.top = `${offset}px`;
    item.style.height = `${height}px`;
    if (height >= view.defaultLineHeight * 2)
      item.appendChild(document.createElement('div')).className = 'cm-hunkRule';
    const buttons = item.appendChild(document.createElement('div'));
    buttons.className = 'cm-hunkButtons';
    const button = buttons.appendChild(
      iconButton(
        'cm-hunkButton',
        chunkAt === null ? i18nT('review.restore_selection') : i18nT('review.undo_block'),
        this.split ? 'arrowRight' : 'discard',
      ),
    );
    button.onclick = () => {
      const { state } = view;
      const chunks = getChunks(state)?.chunks ?? [];
      const original = originalOf(view);
      if (chunkAt === null)
        revert(
          view,
          selectedChanges(state, chunks).map(({ from, to, fromA, toA }) => ({
            from,
            to,
            insert: original.sliceString(fromA, Math.min(toA, original.length), state.lineBreak),
          })),
        );
      else {
        const chunk = chunks.find((candidate) => candidate.fromB === chunkAt);
        if (chunk) revert(view, [chunkRevert(chunk, original, state)]);
      }
    };
    return item;
  }
}

function hunkMarkers(view: EditorView, split: boolean) {
  const { state } = view;
  const { doc } = state;
  const chunks = getChunks(state)?.chunks ?? [];
  const selected = selectedChanges(state, chunks);
  const head = state.selection.main.head;
  const spans = selected.length
    ? [
        {
          from: Math.min(...selected.map(({ from }) => from)),
          to: Math.max(...selected.map(({ to }) => to)),
          current: true,
          chunkAt: null,
        },
      ]
    : chunks.map((chunk) => ({
        from: chunk.fromB,
        to: chunk.toB,
        current: chunk.fromB <= head && head < chunk.toB,
        chunkAt: chunk.fromB,
      }));
  return spans.map(({ from, to, current, chunkAt }) => {
    const start = Math.min(from, doc.length);
    const last = to > from ? Math.min(to - 1, doc.length) : start;
    const first = view.lineBlockAt(start);
    const top = to > from ? textTop(first) : first.top;
    const bottom = to > from ? view.lineBlockAt(last).bottom : widgetsBottom(first);
    const anchor = view.lineBlockAt(Math.min(Math.max(start, view.viewport.from), last));
    return new HunkMarker(
      { offset: top - textTop(anchor), height: bottom - top, current, chunkAt },
      split,
    ).range(anchor.from);
  });
}

function scrollParentOf(element: HTMLElement) {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const { overflowY } = getComputedStyle(parent);
    if (overflowY === 'auto' || overflowY === 'scroll') return parent;
  }
  return null;
}

const layoutGutter = ViewPlugin.fromClass(
  class {
    private readonly schedule = () =>
      this.view.requestMeasure({
        key: this,
        read: () => this.read(),
        write: (layout) => this.write(layout),
      });

    constructor(private readonly view: EditorView) {
      document.addEventListener('scroll', this.schedule, { capture: true, passive: true });
      this.schedule();
    }

    update() {
      this.schedule();
    }

    destroy() {
      document.removeEventListener('scroll', this.schedule, { capture: true });
    }

    private read() {
      const scroller = scrollParentOf(this.view.dom)?.getBoundingClientRect();
      const viewport = { top: scroller?.top ?? 0, bottom: scroller?.bottom ?? innerHeight };
      const hunks = [...this.view.dom.querySelectorAll<HTMLElement>('.cm-hunkItem')].map((item) => {
        const buttons = item.querySelector<HTMLElement>('.cm-hunkButtons')!;
        const { top, height } = item.getBoundingClientRect();
        return { buttons, top, height, size: buttons.offsetHeight };
      });
      const deletions = [
        ...this.view.contentDOM.querySelectorAll<HTMLElement>('.cm-deletedChunk'),
      ].map((chunk) => ({
        numbers: this.view.dom.querySelector<HTMLElement>(
          `[data-deleted-at="${this.view.posAtDOM(chunk)}"]`,
        ),
        heights: [...chunk.querySelectorAll<HTMLElement>('.cm-deletedLine')].map(
          (line) => line.offsetHeight,
        ),
      }));
      return { viewport, hunks, deletions };
    }

    private write({ viewport, hunks, deletions }: ReturnType<typeof this.read>) {
      for (const { buttons, top, height, size } of hunks) {
        const middle = height / 2 - size / 2;
        const visible = [viewport.top - top + size, viewport.bottom - top - size * 2] as const;
        const inside = [size, height - size * 2] as const;
        const clamp = (value: number, [low, high]: readonly [number, number]) =>
          Math.max(low, Math.min(high, value));
        buttons.style.top = `${
          visible[0] < visible[1] && inside[0] < inside[1]
            ? clamp(clamp(middle, visible), inside)
            : middle
        }px`;
      }
      for (const { numbers, heights } of deletions)
        for (const [index, number] of [...(numbers?.children ?? [])].entries())
          if (heights[index]) (number as HTMLElement).style.height = `${heights[index]}px`;
    }
  },
);

const jumpTarget = StateField.define<number | null>({
  create: () => null,
  update: (line, transaction) => {
    if (transaction.isUserEvent('select.byChunk'))
      return transaction.state.doc.lineAt(transaction.state.selection.main.head).from;
    return transaction.docChanged || transaction.selection ? null : line;
  },
  provide: (field) =>
    gutterLineClass.from(field, (line) =>
      line === null ? RangeSet.empty : RangeSet.of([jumpMarker.range(line)]),
    ),
});

const jumpMarker = new (class extends GutterMarker {
  override elementClass = 'cm-jumpTarget';
})();

const signWidth = `calc(${codeLayout.lineNumberPaddingEnd}rem + 1ch)`;
const buttonSize = `calc(var(--code-size) * ${codeLayout.lineHeight} - 0.25rem)`;

export function diffGutter({ editable, split }: { editable: boolean; split: boolean }) {
  return [
    folds,
    jumpTarget,
    gutter({
      class: 'cm-diffGutter',
      markers: (view) => {
        const markers: Range<GutterMarker>[] = [];
        for (const { from } of view.state.field(folds).expanded)
          markers.push(new FoldMarker(from, null).range(from));
        if (editable) markers.push(...hunkMarkers(view, split));
        return RangeSet.of(markers, true);
      },
      widgetMarker: (_, widget, block) =>
        widget instanceof FoldWidget ? new FoldMarker(block.from, widget.lines) : null,
    }),
    lineNumberWidgetMarker.of((view, _, block) => {
      if (split) return null;
      const chunk = getChunks(view.state)?.chunks.find(
        (candidate) => candidate.fromB === block.from && candidate.fromA < candidate.toA,
      );
      if (!chunk) return null;
      const original = getOriginalDoc(view.state);
      const first = original.lineAt(chunk.fromA).number;
      const last = original.lineAt(Math.min(chunk.toA - 1, original.length)).number;
      return new DeletedNumbers(block.from, first, last - first + 1);
    }),
    gutterWidgetClass.of((_, widget) => (widget instanceof FoldWidget ? foldRow : null)),
    layoutGutter,
    EditorView.theme({
      '.cm-gutters': { paddingLeft: '0' },
      '.cm-diffGutter': { width: `${codeLayout.inset}rem` },
      '.cm-diffGutter .cm-gutterElement': { position: 'relative' },
      '.cm-gutterElement.cm-foldRow, .cm-line.cm-expandedLine': {
        backgroundColor: 'var(--field)',
      },
      '.cm-foldedLines': {
        color: 'var(--ink)',
        background: 'var(--field)',
        cursor: 'pointer',
        userSelect: 'none',
      },
      '.cm-foldedLines:hover': { background: 'var(--hover)' },
      '.cm-lineNumbers .cm-gutterElement.cm-jumpTarget': {
        color: 'var(--accent-ink)',
        boxShadow: 'inset 2px 0 var(--accent-ink)',
      },
      '.cm-lineNumbers .cm-gutterElement.cm-deletedNumbers': { padding: '0' },
      '.cm-deletedNumbers > div': {
        position: 'relative',
        padding: `0 ${signWidth} 0 ${codeLayout.lineNumberPaddingStart}rem`,
      },
      '.cm-foldButton': {
        position: 'absolute',
        inset: '0',
        display: 'grid',
        placeItems: 'center',
        padding: '0',
        border: '0',
        borderRadius: 'var(--radius-control)',
        color: 'var(--ink-2)',
        background: 'transparent',
        cursor: 'pointer',
      },
      '.cm-foldButton:hover': { color: 'var(--ink)', background: 'var(--hover)' },
      '.cm-foldButton:focus-visible': {
        outline: 'none',
        boxShadow: 'inset 0 0 0 1px var(--accent-ink)',
      },
      '.cm-hunkItem': {
        position: 'absolute',
        insetInline: '0',
        zIndex: '1',
        opacity: '0',
        transition: 'opacity var(--transition-duration-slow) var(--ease-out-strong)',
      },
      '.cm-diffGutter:hover .cm-hunkItem, .cm-hunkItem:focus-within': {
        opacity: '1',
        transitionDuration: 'var(--transition-duration-press)',
      },
      '.cm-hunkItem.cm-hunkItemCurrent': { opacity: '1', transition: 'none' },
      '.cm-hunkRule': {
        position: 'absolute',
        insetBlock: '0',
        insetInlineStart: 'calc(50% - 1px)',
        width: '2px',
        backgroundColor: 'var(--line-strong)',
      },
      '.cm-hunkButtons': {
        position: 'absolute',
        insetInline: '0',
        display: 'flex',
        justifyContent: 'center',
      },
      '.cm-hunkButton': {
        display: 'grid',
        placeItems: 'center',
        width: buttonSize,
        height: buttonSize,
        padding: '0',
        border: '0',
        borderRadius: 'var(--radius-inline-control)',
        color: 'var(--ink-2)',
        backgroundColor: 'var(--surface)',
        boxShadow: 'var(--shadow-btn)',
        cursor: 'pointer',
        transition: 'transform var(--transition-duration-press) var(--ease-spring)',
      },
      '.cm-hunkButton:hover': {
        color: 'var(--ink)',
        backgroundImage: 'linear-gradient(var(--hover), var(--hover))',
      },
      '.cm-hunkButton:active': { transform: 'scale(var(--press-scale))' },
      '.cm-hunkButton:focus-visible': {
        outline: '2px solid var(--accent-ink)',
        outlineOffset: '2px',
      },
      '.cm-hunkButton svg, .cm-foldButton svg': {
        width: '1rem',
        height: '1rem',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: '1.5',
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      },
      '.cm-hunkButton svg': { width: '0.875rem', height: '0.875rem' },
      '@media (prefers-reduced-motion: reduce)': {
        '.cm-hunkItem, .cm-hunkButton': { transition: 'none' },
      },
    }),
  ];
}
