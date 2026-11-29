import { ensureSyntaxTree, language } from '@codemirror/language';
import type { ChangeSpec, EditorState } from '@codemirror/state';
import type { TransactionSpec } from '@codemirror/state';

export type MarkdownFormatEditor = {
  state: EditorState;
  dispatch: (spec: TransactionSpec) => void;
};

export type BlockType =
  'paragraph' | `heading${1 | 2 | 3 | 4 | 5 | 6}` | 'ordered' | 'bullet' | 'task';
export type InlineStyle = 'StrongEmphasis' | 'Emphasis';
export type SelectionFormat = {
  bold: boolean;
  italic: boolean;
  link: boolean;
  singleLine: boolean;
  block: BlockType;
};

const inlineMarkers: Record<InlineStyle, string> = { StrongEmphasis: '**', Emphasis: '*' };
const blockPrefix =
  /^([ \t]*(?:>[ \t]?)*[ \t]*)(?:(#{1,6})[ \t]+|[-*+][ \t]+(\[[ xX]\][ \t]+)?|\d+[.)][ \t]+(?:\[[ xX]\][ \t]+)?)?/;

function formattingTree(state: EditorState, to: number) {
  return (
    ensureSyntaxTree(state, state.doc.lineAt(to).to) ??
    state.facet(language)?.parser.parse(state.doc.toString())
  );
}

function enclosing(state: EditorState, name: string, from: number, to: number) {
  const tree = formattingTree(state, to);
  if (!tree) return null;
  for (let node = tree.resolveInner(from, 1); ; node = node.parent) {
    if (node.name === name && node.from <= from && node.to >= to) return node;
    if (!node.parent) return null;
  }
}

type SourceRange = { from: number; to: number };
type InlineRange = { open: SourceRange; close: SourceRange };
type FormattingTree = ReturnType<typeof formattingTree>;

function inlineRanges(tree: FormattingTree, from: number, to: number, style: InlineStyle) {
  const ranges: InlineRange[] = [];
  tree?.iterate({
    from: Math.max(0, from - 1),
    to: to + 1,
    enter: (ref) => {
      if (ref.name !== style) return;
      const [open, close] = ref.node.getChildren('EmphasisMark');
      if (open && close && open.from <= to && close.to >= from) ranges.push({ open, close });
    },
  });
  return ranges;
}

function hasInlineText(state: EditorState, tree: FormattingTree, from: number, to: number) {
  if (from >= to) return false;
  let cursor = from;
  let hasText = false;
  tree?.iterate({
    from,
    to,
    enter: (ref) => {
      const marker =
        ref.name === 'EmphasisMark' ||
        ref.name === 'StrikethroughMark' ||
        ref.name === 'LinkMark' ||
        ref.name === 'CodeMark' ||
        ref.name === 'LinkTitle' ||
        (ref.name === 'URL' && ref.node.parent?.name === 'Link');
      if (!marker || ref.to <= cursor || ref.from >= to) return;
      if (ref.from > cursor && state.doc.sliceString(cursor, ref.from).trim()) hasText = true;
      cursor = Math.min(ref.to, to);
      return false;
    },
  });
  return hasText || Boolean(state.doc.sliceString(cursor, to).trim());
}

function isStyled(
  state: EditorState,
  tree: FormattingTree,
  from: number,
  to: number,
  ranges: InlineRange[],
) {
  let covered = from;
  for (const { open, close } of ranges) {
    if (open.to >= to || close.from <= from) continue;
    if (hasInlineText(state, tree, covered, open.from)) return false;
    covered = Math.max(covered, close.to);
  }
  return covered > from && !hasInlineText(state, tree, covered, to);
}

function inlineSelection(
  state: EditorState,
  tree: FormattingTree,
  from: number,
  to: number,
  style: InlineStyle,
) {
  const existing = inlineRanges(tree, from, to, style);
  let ranges: SourceRange[] = [];
  for (let line = state.doc.lineAt(from); ; line = state.doc.line(line.number + 1)) {
    const contentFrom = line.from + blockPrefix.exec(line.text)![0].length;
    ranges.push({ from: Math.max(from, contentFrom), to: Math.min(to, line.to) });
    if (line.to >= to) break;
  }
  tree?.iterate({
    from,
    to,
    enter: (ref) => {
      if (ref.name === style) return;
      const marker =
        ref.name === 'Link'
          ? 'LinkMark'
          : ref.name === 'Emphasis' || ref.name === 'StrongEmphasis'
            ? 'EmphasisMark'
            : ref.name === 'Strikethrough'
              ? 'StrikethroughMark'
              : null;
      if (!marker) return;
      const [open, close] = ref.node.getChildren(marker);
      if (!open || !close) return;
      ranges = ranges.flatMap((range) => {
        if (range.from >= ref.to || range.to <= ref.from) return [range];
        const startsInside = range.from > ref.from;
        const endsInside = range.to < ref.to;
        if (!startsInside && !endsInside) return [range];
        return [
          ...(startsInside ? [] : [{ from: range.from, to: ref.from }]),
          { from: Math.max(range.from, open.to), to: Math.min(range.to, close.from) },
          ...(endsInside ? [] : [{ from: ref.to, to: range.to }]),
        ];
      });
    },
  });
  const selected = ranges.flatMap((range) => {
    if (range.to <= range.from) return [];
    const text = state.doc.sliceString(range.from, range.to);
    const start = range.from + text.length - text.trimStart().length;
    const end = start + text.trim().length;
    return end > start ? [{ from: start, to: end }] : [];
  });
  const active =
    selected.length > 0 &&
    selected.every((range) => isStyled(state, tree, range.from, range.to, existing));
  return { selected, existing, active };
}

function removeInline(
  state: EditorState,
  tree: FormattingTree,
  { open, close }: InlineRange,
  from: number,
  to: number,
  marker: string,
): ChangeSpec[] {
  const left = state.doc.sliceString(open.to, Math.max(from, open.to)).trimEnd();
  const right = state.doc.sliceString(Math.min(to, close.from), close.from).trimStart();
  const keepLeft = hasInlineText(state, tree, open.to, open.to + left.length);
  const keepRight = hasInlineText(state, tree, close.from - right.length, close.from);
  return [
    { from: open.from, to: open.to, insert: keepLeft ? marker : '' },
    ...(keepLeft ? [{ from: open.to + left.length, insert: marker }] : []),
    ...(keepRight ? [{ from: close.from - right.length, insert: marker }] : []),
    { from: close.from, to: close.to, insert: keepRight ? marker : '' },
  ];
}

function sourceWithoutStyle(state: EditorState, from: number, to: number, style: InlineStyle) {
  const tree = formattingTree(state, to);
  const other = style === 'StrongEmphasis' ? 'Emphasis' : 'StrongEmphasis';
  const markers = ([style, other] as const)
    .flatMap((type) =>
      inlineRanges(tree, from, to, type).flatMap(({ open, close }) =>
        [open, close].map((mark) => ({ mark, preserved: type === other })),
      ),
    )
    .sort((left, right) => left.mark.from - right.mark.from);
  let source = '';
  let cursor = from;
  for (const { mark: marker, preserved } of markers) {
    if (marker.to <= cursor || marker.from >= to) continue;
    if (marker.from > cursor) source += state.doc.sliceString(cursor, marker.from);
    if (preserved) {
      const text = state.doc.sliceString(Math.max(cursor, marker.from), Math.min(marker.to, to));
      source += `\0${text}\0`;
    }
    cursor = Math.min(marker.to, to);
  }
  return source + state.doc.sliceString(cursor, to);
}

function blockTypeOf(text: string): BlockType {
  const match = blockPrefix.exec(text)!;
  const marker = match[0].slice(match[1]!.length);
  if (match[2]) return `heading${match[2].length as 1 | 2 | 3 | 4 | 5 | 6}`;
  if (/^\d/.test(marker)) return 'ordered';
  if (match[3]) return 'task';
  return marker ? 'bullet' : 'paragraph';
}

export function selectionFormat(state: EditorState): SelectionFormat {
  const { from, to } = state.selection.main;
  const first = state.doc.lineAt(from);
  const tree = formattingTree(state, to);
  return {
    bold: inlineSelection(state, tree, from, to, 'StrongEmphasis').active,
    italic: inlineSelection(state, tree, from, to, 'Emphasis').active,
    link: enclosing(state, 'Link', from, to) !== null,
    singleLine: first.number === state.doc.lineAt(to).number,
    block: blockTypeOf(first.text),
  };
}

export function toggleInline(view: MarkdownFormatEditor, style: InlineStyle) {
  const { state } = view;
  const { from, to } = state.selection.main;
  const marker = inlineMarkers[style];
  const tree = formattingTree(state, to);
  const { selected: ranges, existing, active } = inlineSelection(state, tree, from, to, style);
  const apply = (changes: ChangeSpec[]) => {
    const updates = state.changes(changes);
    if (updates.empty) return false;
    let first = state.doc.length;
    let last = 0;
    updates.iterChangedRanges((from, to) => {
      first = Math.min(first, from);
      last = Math.max(last, to);
    });
    const start = state.doc.lineAt(first).from;
    const end = state.doc.lineAt(last).to;
    const next = state.update({ changes: updates }).state;
    const nextStart = updates.mapPos(start, -1);
    const nextEnd = updates.mapPos(end, 1);
    if (
      sourceWithoutStyle(state, start, end, style) !==
      sourceWithoutStyle(next, nextStart, nextEnd, style)
    )
      return false;
    view.dispatch({ changes: updates });
    return true;
  };
  const alternate = marker.replaceAll('*', '_');
  if (active) {
    const affected = existing.filter(({ open, close }) => open.to < to && close.from > from);
    const remove = (delimiter: string) =>
      affected.flatMap((range) => removeInline(state, tree, range, from, to, delimiter));
    if (!apply(remove(marker))) apply(remove(alternate));
    return;
  }
  const changes: ChangeSpec[] = [];
  for (const { open, close } of existing) {
    if (!ranges.some((range) => range.from <= close.to && range.to >= open.from)) continue;
    ranges.push({ from: open.from, to: close.to });
    changes.push({ from: open.from, to: open.to }, { from: close.from, to: close.to });
  }
  const merged: SourceRange[] = [];
  for (const range of ranges.sort((left, right) => left.from - right.from)) {
    const previous = merged.at(-1);
    if (previous && previous.to >= range.from) previous.to = Math.max(previous.to, range.to);
    else merged.push(range);
  }
  const add = (delimiter: string): ChangeSpec[] => [
    ...changes,
    ...merged.flatMap((range) => [
      { from: range.from, insert: delimiter },
      { from: range.to, insert: delimiter },
    ]),
  ];
  if (!apply(add(marker))) apply(add(alternate));
}

export function setLink(view: MarkdownFormatEditor, url: string) {
  const { from, to } = view.state.selection.main;
  const target = url.replace(/[\s()<>]/g, encodeURIComponent);
  view.dispatch({
    changes: [
      { from, insert: '[' },
      { from: to, insert: `](${target})` },
    ],
  });
}

export function removeLink(view: MarkdownFormatEditor) {
  const { state } = view;
  const { from, to } = state.selection.main;
  const link = enclosing(state, 'Link', from, to);
  const [open, close] = link?.getChildren('LinkMark') ?? [];
  if (!link || !open || !close) return;
  view.dispatch({ changes: [open, { from: close.from, to: link.to }] });
}

export function setBlockType(view: MarkdownFormatEditor, type: BlockType) {
  const { state } = view;
  const { from, to } = state.selection.main;
  const changes: ChangeSpec[] = [];
  let index = 0;
  for (let line = state.doc.lineAt(from); ; line = state.doc.line(line.number + 1)) {
    if (line.text.trim() && blockTypeOf(line.text) !== type) {
      const match = blockPrefix.exec(line.text)!;
      const indent = match[1]!;
      const marker =
        type === 'paragraph'
          ? indent
          : type === 'bullet'
            ? `${indent}- `
            : type === 'task'
              ? `${indent}- [ ] `
              : type === 'ordered'
                ? `${indent}${index + 1}. `
                : `${indent.trimStart()}${'#'.repeat(Number(type.slice('heading'.length)))} `;
      changes.push({ from: line.from, to: line.from + match[0].length, insert: marker });
    }
    if (line.text.trim()) index += 1;
    if (line.to >= to) break;
  }
  view.dispatch({ changes });
}
