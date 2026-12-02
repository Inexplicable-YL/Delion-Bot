import { useRef, useState, type RefObject } from 'react';
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  redoDepth,
  undoDepth,
} from '@codemirror/commands';
import { LanguageDescription, syntaxHighlighting } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import {
  getChunks,
  getOriginalDoc,
  MergeView,
  originalDocChangeEffect,
  unifiedMergeView,
} from '@codemirror/merge';
import {
  Annotation,
  ChangeSet,
  Compartment,
  EditorState,
  Facet,
  RangeSet,
  StateField,
  Text,
  Transaction,
  type Extension,
} from '@codemirror/state';
import { EditorView, gutterLineClass, GutterMarker, keymap, lineNumbers } from '@codemirror/view';
import {
  codeHighlightStyle,
  codeIndentGuides,
  codeLayout,
  connectCodeScrollbars,
  editorFindTarget,
  editorSearchKeymap,
  findHighlights,
  lineSeparatorOf,
  replaceDocument,
  syncFind,
  useEditorSettings,
  type FindTarget,
} from '../../../document/view';
import { basenameOf } from '../file-paths';
import {
  contextExpanded,
  diffGutter,
  foldsChanged,
  toggleAllContext,
  toggleContextAt,
} from './diff-gutter';

export type DiffEditorState = {
  canUndo: boolean;
  canRedo: boolean;
  contextExpanded: boolean;
  findTarget: FindTarget;
};

type DiffCallbacks = {
  onChange?: (text: string, undoRedo?: true) => void;
  onSave?: () => void;
  onState: (state: DiffEditorState) => void;
};

const diffCallbacks = Facet.define<DiffCallbacks, DiffCallbacks>({
  combine: (values) => values[0]!,
});
const callbacksConf = new Compartment();
const languageConf = new Compartment();
const wrappingConf = new Compartment();
const unifiedConf = new Compartment();
const externalSync = Annotation.define<boolean>();

const normalized = (text: string) => text.replace(/\r\n?/g, '\n');

const unified = (original: string | Text) =>
  unifiedMergeView({ original, mergeControls: false, gutter: false });

class SignMarker extends GutterMarker {
  constructor(override readonly elementClass: string) {
    super();
  }
}

const insertedSign = new SignMarker('cm-diffInserted');
const removedSign = new SignMarker('cm-diffRemoved');

function changeSigns(state: EditorState) {
  const info = getChunks(state);
  if (!info) return RangeSet.empty;
  const original = info.side === 'a';
  const marker = original ? removedSign : insertedSign;
  const ranges = [];
  for (const chunk of info.chunks) {
    const end = Math.min(original ? chunk.toA : chunk.toB, state.doc.length + 1);
    for (let position = original ? chunk.fromA : chunk.fromB; position < end;) {
      const line = state.doc.lineAt(position);
      ranges.push(marker.range(line.from));
      position = line.to + 1;
    }
  }
  return RangeSet.of(ranges);
}

const diffSigns = StateField.define<RangeSet<GutterMarker>>({
  create: changeSigns,
  update: (signs, transaction) =>
    getChunks(transaction.state)?.chunks === getChunks(transaction.startState)?.chunks
      ? signs
      : changeSigns(transaction.state),
  provide: (field) => gutterLineClass.from(field),
});

const signWidth = `calc(${codeLayout.lineNumberPaddingEnd}rem + 1ch)`;

const diffTheme = EditorView.theme({
  '&': { fontSize: `${codeLayout.fontSize}rem`, backgroundColor: 'transparent' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': {
    fontFamily: 'var(--font-mono)',
    lineHeight: String(codeLayout.lineHeight),
  },
  '.cm-content': {
    caretColor: 'var(--syntax-caret)',
    paddingTop: '0',
    paddingBottom: `calc(${codeLayout.inset}rem + ${codeLayout.contentBlockPadding}px)`,
    paddingRight: `${codeLayout.inset}rem`,
  },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--syntax-caret)' },
  '.cm-gutters': {
    border: 'none',
    backgroundColor: 'var(--workbench-surface, var(--page))',
    color: 'var(--ink-3)',
  },
  '.cm-lineNumbers .cm-gutterElement': {
    position: 'relative',
    minWidth: codeLayout.lineNumberWidth,
    padding: `0 ${signWidth} 0 ${codeLayout.lineNumberPaddingStart}rem`,
  },
  '.cm-lineNumbers .cm-diffInserted::after, .cm-lineNumbers .cm-diffRemoved::after': {
    position: 'absolute',
    insetInlineEnd: '0',
    width: signWidth,
    textAlign: 'center',
  },
  '.cm-lineNumbers .cm-diffInserted::after': { content: '"+"', color: 'var(--success)' },
  '.cm-lineNumbers .cm-diffRemoved::after': { content: '"−"', color: 'var(--danger)' },
  '&.cm-merge-a.cm-editor .cm-changedLine, &.cm-editor .cm-deletedChunk': {
    backgroundColor: 'var(--diff-removed-line)',
  },
  '&.cm-merge-b.cm-editor .cm-changedLine': { backgroundColor: 'var(--diff-added-line)' },
  '&.cm-merge-a.cm-editor .cm-line .cm-changedText, &.cm-editor .cm-content .cm-deletedChunk .cm-deletedText':
    { background: 'var(--diff-removed-word)' },
  '&.cm-merge-b.cm-editor .cm-line .cm-changedText': { background: 'var(--diff-added-word)' },
  '&.cm-editor .cm-content .cm-deletedChunk': { paddingLeft: '0' },
  '&.cm-editor .cm-content .cm-mergeSpacer': {
    backgroundImage:
      'repeating-linear-gradient(-45deg, transparent 0 4px, var(--line-strong) 4px 5px)',
  },
});

function reportState(view: EditorView, editable: boolean) {
  const { selection, focus, replace } = editorFindTarget(view);
  view.state.facet(diffCallbacks).onState({
    canUndo: undoDepth(view.state) > 0,
    canRedo: redoDepth(view.state) > 0,
    contextExpanded: contextExpanded(view.state),
    findTarget: editable ? { selection, focus, replace } : { selection, focus },
  });
}

type MountedDiff = {
  a: EditorView | null;
  b: EditorView;
  merge: MergeView | null;
  options: { before: string; wordWrap: boolean };
};

export function MergeDiff({
  path,
  before,
  after,
  split,
  editable,
  initialContextExpanded = false,
  find,
  onChange,
  onSave,
  onState,
  editorRef,
  scrollbarsRef,
}: {
  path: string;
  before: string;
  after: string;
  split: boolean;
  editable: boolean;
  initialContextExpanded?: boolean;
  find: Parameters<typeof syncFind>[1];
  onChange?: DiffCallbacks['onChange'];
  onSave?: () => void;
  onState: (state: DiffEditorState) => void;
  editorRef: RefObject<EditorView | null>;
  scrollbarsRef: RefObject<HTMLDivElement | null>;
}) {
  const wordWrap = useEditorSettings((state) => state.wordWrap);
  const mounted = useRef<MountedDiff | null>(null);
  const callbacks: DiffCallbacks = { onChange, onSave, onState };
  const [attach] = useState(() => (element: HTMLDivElement | null) => {
    if (!element) return;
    const shared: Extension[] = [
      languageConf.of([]),
      diffSigns,
      codeIndentGuides,
      wrappingConf.of(wordWrap ? EditorView.lineWrapping : []),
      diffTheme,
      syntaxHighlighting(codeHighlightStyle),
      EditorView.contentAttributes.of({ spellcheck: 'false' }),
    ];
    const current: Extension[] = [
      EditorState.lineSeparator.of(lineSeparatorOf(after)),
      EditorState.readOnly.of(!editable),
      callbacksConf.of(diffCallbacks.of(callbacks)),
      findHighlights,
      ...(editable ? [history()] : []),
      keymap.of([
        ...(editable
          ? [
              {
                key: 'Mod-s',
                run: (view: EditorView) => {
                  view.state.facet(diffCallbacks).onSave?.();
                  return true;
                },
              },
            ]
          : []),
        ...editorSearchKeymap,
        ...defaultKeymap,
        ...(editable ? [...historyKeymap, indentWithTab] : []),
      ]),
      EditorView.updateListener.of((update) => {
        if (
          update.docChanged &&
          !update.transactions.some((transaction) => transaction.annotation(externalSync))
        ) {
          const undoRedo = update.transactions.every(
            (transaction) =>
              !transaction.docChanged ||
              transaction.isUserEvent('undo') ||
              transaction.isUserEvent('redo'),
          );
          const { onChange } = update.state.facet(diffCallbacks);
          if (undoRedo) onChange?.(update.state.sliceDoc(), true);
          else onChange?.(update.state.sliceDoc());
        }
        if (
          update.docChanged ||
          update.selectionSet ||
          foldsChanged(update.startState, update.state)
        )
          reportState(update.view, editable);
      }),
      EditorView.domEventHandlers({
        blur: (_, view) => {
          view.state.facet(diffCallbacks).onSave?.();
          return false;
        },
      }),
    ];
    let a: EditorView | null = null;
    let b: EditorView;
    let merge: MergeView | null = null;
    if (split) {
      merge = new MergeView({
        a: {
          doc: before,
          extensions: [
            diffGutter({ editable: false, split }),
            lineNumbers(),
            ...shared,
            EditorState.readOnly.of(true),
          ],
        },
        b: {
          doc: after,
          extensions: [diffGutter({ editable, split }), lineNumbers(), ...shared, ...current],
        },
        parent: element,
        gutter: false,
      });
      merge.a.dom.parentElement!.style.flex = '0 0 var(--review-split)';
      a = merge.a;
      b = merge.b;
    } else {
      b = new EditorView({
        parent: element,
        state: EditorState.create({
          doc: after,
          extensions: [
            diffGutter({ editable, split }),
            lineNumbers(),
            ...shared,
            ...current,
            unifiedConf.of(unified(before)),
          ],
        }),
      });
    }
    mounted.current = { a, b, merge, options: { before, wordWrap } };
    editorRef.current = b;
    if (initialContextExpanded) toggleAllContext(b);
    const scrollbars = connectCodeScrollbars(
      [a, b].flatMap((view) => (view ? [view.scrollDOM] : [])),
      Array.from(
        scrollbarsRef.current?.querySelectorAll<HTMLDivElement>('[data-code-scrollbar]') ?? [],
      ),
      '.cm-gutters',
      '.cm-content',
    );
    let destroyed = false;
    void LanguageDescription.matchFilename(languages, basenameOf(path))
      ?.load()
      .then((support) => {
        if (destroyed) return;
        if (a) a.dispatch({ effects: languageConf.reconfigure(support) });
        b.dispatch({
          effects: [
            languageConf.reconfigure(support),
            ...(a ? [] : [unifiedConf.reconfigure(unified(getOriginalDoc(b.state)))]),
          ],
        });
      });
    reportState(b, editable);
    return () => {
      destroyed = true;
      scrollbars.disconnect();
      if (merge) merge.destroy();
      else b.destroy();
      mounted.current = null;
      editorRef.current = null;
    };
  });
  const sync = (element: HTMLDivElement | null) => {
    const current = mounted.current;
    if (!element || !current) return;
    const { a, b, options } = current;
    current.options = { before, wordWrap };
    if (b.state.facet(diffCallbacks) !== callbacks)
      b.dispatch({ effects: callbacksConf.reconfigure(diffCallbacks.of(callbacks)) });
    if (options.wordWrap !== wordWrap)
      for (const view of [a, b])
        view?.dispatch({
          effects: wrappingConf.reconfigure(wordWrap ? EditorView.lineWrapping : []),
        });
    if (options.before !== before) {
      if (a)
        a.dispatch({
          changes: replaceDocument(a.state.doc.toString(), normalized(before)),
          annotations: Transaction.addToHistory.of(false),
        });
      else {
        const original = getOriginalDoc(b.state);
        const changes = ChangeSet.of(
          replaceDocument(original.toString(), normalized(before)),
          original.length,
        );
        b.dispatch({ effects: originalDocChangeEffect(b.state, changes) });
      }
    }
    const text = b.state.doc.toString();
    if (text !== normalized(after)) {
      const changes = replaceDocument(text, normalized(after));
      b.dispatch({
        changes: { ...changes, insert: Text.of(changes.insert.split('\n')) },
        annotations: [externalSync.of(true), Transaction.addToHistory.of(false)],
      });
    }
    syncFind(b, find, (position) => toggleContextAt(b, position, true));
  };
  return (
    <div ref={sync}>
      <div ref={attach} />
    </div>
  );
}
