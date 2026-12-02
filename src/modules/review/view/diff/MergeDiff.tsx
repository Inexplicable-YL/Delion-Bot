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
  Transaction,
  type Extension,
} from '@codemirror/state';
import { EditorView, keymap, lineNumbers } from '@codemirror/view';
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
import { revertGutter } from './revert-gutter';

export type DiffEditorState = { canUndo: boolean; canRedo: boolean; findTarget: FindTarget };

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
const collapse = { margin: 3, minSize: 4 };

const normalized = (text: string) => text.replace(/\r\n?/g, '\n');

const unified = (original: string, expanded: boolean) =>
  unifiedMergeView({
    original,
    mergeControls: false,
    collapseUnchanged: expanded ? undefined : collapse,
  });

const diffTheme = EditorView.theme({
  '&': { fontSize: `${codeLayout.fontSize}rem`, backgroundColor: 'transparent' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': {
    fontFamily: 'var(--font-mono)',
    lineHeight: String(codeLayout.lineHeight),
  },
  '.cm-content': {
    caretColor: 'var(--syntax-caret)',
    paddingBlock: `${codeLayout.contentBlockPadding}px`,
    paddingRight: `${codeLayout.inset}rem`,
  },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--syntax-caret)' },
  '.cm-gutters': {
    border: 'none',
    backgroundColor: 'var(--workbench-surface, var(--page))',
    color: 'var(--ink-3)',
    paddingLeft: `${codeLayout.inset}rem`,
  },
  '.cm-lineNumbers .cm-gutterElement': {
    minWidth: codeLayout.lineNumberWidth,
    padding: `0 ${codeLayout.lineNumberPaddingEnd}rem 0 ${codeLayout.lineNumberPaddingStart}rem`,
  },
  '&.cm-merge-a.cm-editor .cm-changedLine, &.cm-editor .cm-deletedChunk': {
    backgroundColor: 'var(--diff-removed-line)',
  },
  '&.cm-merge-b.cm-editor .cm-changedLine': { backgroundColor: 'var(--diff-added-line)' },
  '&.cm-merge-a.cm-editor .cm-line .cm-changedText, &.cm-editor .cm-content .cm-deletedChunk .cm-deletedText':
    { background: 'var(--diff-removed-word)' },
  '&.cm-merge-b.cm-editor .cm-line .cm-changedText': { background: 'var(--diff-added-word)' },
  '&.cm-merge-a.cm-editor .cm-gutters .cm-changedLineGutter, &.cm-editor .cm-gutters .cm-deletedLineGutter':
    { background: 'var(--danger)' },
  '&.cm-merge-b.cm-editor .cm-gutters .cm-changedLineGutter': { background: 'var(--success)' },
  '&.cm-editor .cm-content .cm-collapsedLines': {
    color: 'var(--ink-2)',
    background: 'var(--field)',
  },
  '&.cm-editor .cm-content .cm-collapsedLines:hover': {
    color: 'var(--ink)',
    background: 'var(--hover)',
  },
});

const diffPhrases = EditorState.phrases.of({ '$ unchanged lines': '$ 个隐藏的行' });

function reportState(view: EditorView, editable: boolean) {
  const { selection, focus, replace } = editorFindTarget(view);
  view.state.facet(diffCallbacks).onState({
    canUndo: undoDepth(view.state) > 0,
    canRedo: redoDepth(view.state) > 0,
    findTarget: editable ? { selection, focus, replace } : { selection, focus },
  });
}

type MountedDiff = {
  a: EditorView | null;
  b: EditorView;
  merge: MergeView | null;
  options: { before: string; expanded: boolean; wordWrap: boolean };
};

export function MergeDiff({
  path,
  before,
  after,
  split,
  editable,
  expanded,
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
  expanded: boolean;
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
      lineNumbers(),
      codeIndentGuides,
      wrappingConf.of(wordWrap ? EditorView.lineWrapping : []),
      diffTheme,
      diffPhrases,
      syntaxHighlighting(codeHighlightStyle),
      EditorView.contentAttributes.of({ spellcheck: 'false' }),
    ];
    const current: Extension[] = [
      EditorState.lineSeparator.of(lineSeparatorOf(after)),
      EditorState.readOnly.of(!editable),
      callbacksConf.of(diffCallbacks.of(callbacks)),
      findHighlights,
      ...(editable ? [history(), revertGutter] : []),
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
        if (update.docChanged || update.selectionSet) reportState(update.view, editable);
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
        a: { doc: before, extensions: [...shared, EditorState.readOnly.of(true)] },
        b: { doc: after, extensions: [...shared, ...current] },
        parent: element,
        collapseUnchanged: expanded ? undefined : collapse,
      });
      merge.a.dom.parentElement!.style.flex = '0 0 var(--review-split)';
      a = merge.a;
      b = merge.b;
    } else {
      b = new EditorView({
        parent: element,
        state: EditorState.create({
          doc: after,
          extensions: [...shared, ...current, unifiedConf.of(unified(before, expanded))],
        }),
      });
    }
    mounted.current = { a, b, merge, options: { before, expanded, wordWrap } };
    editorRef.current = b;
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
        for (const view of [a, b]) view?.dispatch({ effects: languageConf.reconfigure(support) });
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
    const { a, b, merge, options } = current;
    current.options = { before, expanded, wordWrap };
    if (b.state.facet(diffCallbacks) !== callbacks)
      b.dispatch({ effects: callbacksConf.reconfigure(diffCallbacks.of(callbacks)) });
    if (options.wordWrap !== wordWrap)
      for (const view of [a, b])
        view?.dispatch({
          effects: wrappingConf.reconfigure(wordWrap ? EditorView.lineWrapping : []),
        });
    if (options.expanded !== expanded) {
      if (merge) merge.reconfigure({ collapseUnchanged: expanded ? undefined : collapse });
      else b.dispatch({ effects: unifiedConf.reconfigure(unified(before, expanded)) });
    }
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
    if (text !== normalized(after))
      b.dispatch({
        changes: replaceDocument(text, normalized(after)),
        annotations: [externalSync.of(true), Transaction.addToHistory.of(false)],
      });
    syncFind(b, find);
  };
  return (
    <div ref={sync}>
      <div ref={attach} />
    </div>
  );
}
