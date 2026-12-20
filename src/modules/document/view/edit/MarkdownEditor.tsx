import { t as i18nT } from '../../../../core/protocol/i18n';
import { useId, useRef, useState, type ReactNode } from 'react';
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  redo,
  redoDepth,
  undo,
  undoDepth,
} from '@codemirror/commands';
import {
  ArrowUturnLeftIcon as Undo,
  ArrowUturnRightIcon as Redo,
  DocumentDuplicateIcon as Copy,
} from '@heroicons/react/24/outline';
import { markdown, markdownKeymap, markdownLanguage } from '@codemirror/lang-markdown';
import { LanguageDescription, syntaxHighlighting } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { Annotation, Compartment, EditorState, Facet, Transaction } from '@codemirror/state';
import type { Extension } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, placeholder } from '@codemirror/view';
import { CodeScrollbar } from '../viewers/CodeScrollbar';
import { connectCodeScrollbars } from '../viewers/code-scrollbars';
import { useEditorSettings } from '../viewers/editor-settings';
import { documentFind } from '../find/FindBubble';
import { useFindStore, type FindTarget } from '../find/find';
import {
  editorFindTarget,
  editorSearchKeymap,
  findHighlights,
  syncFind,
} from '../find/find-highlight';
import {
  codeHighlightStyle,
  codeIndentGuides,
  codeLayout,
  markdownHighlightStyle,
} from '../render/syntax-highlight';
import { formatByName } from '../../../../core/protocol/files';
import { errorMessage } from '../../../../core/protocol/contract';
import {
  DocumentToolbarButton,
  DocumentToolbarDivider,
  type DocumentFind,
} from '../../../../ui/DocumentToolbar';
import { showToast } from '../../../../ui/Toast';
import { SelectionToolbar } from './SelectionToolbar';
import type { MarkdownSelection } from '../render/markdown-source-map';

const editorTheme = EditorView.theme({
  '&': {
    height: '100%',
    fontSize: 'var(--code-size)',
    backgroundColor: 'transparent',
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': {
    fontFamily: 'var(--font-mono)',
    lineHeight: String(codeLayout.lineHeight),
    padding: `${codeLayout.inset}rem`,
  },
  '.cm-content': { caretColor: 'var(--syntax-caret)', maxWidth: '60rem', margin: '0 auto' },
  '&.cm-source-file .cm-scroller': { padding: `${codeLayout.inset}rem 0` },
  '&.cm-source-file .cm-content': {
    maxWidth: 'none',
    margin: '0',
    paddingBlock: `${codeLayout.contentBlockPadding}px`,
    paddingBottom: `calc(${codeLayout.contentBlockPadding}px + var(--document-chat-inset, 0px))`,
    paddingRight: `${codeLayout.inset}rem`,
    textAlign: 'left',
  },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--syntax-caret)' },
  '.cm-placeholder': { color: 'var(--ink-3)' },
  '.cm-scroller:has(.cm-gutters)': { paddingLeft: '0' },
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
});

type ResolvedLanguage =
  { kind: 'markdown' } | { kind: 'code'; language: LanguageDescription } | { kind: 'text' };

const languageConf = new Compartment();
const placeholderConf = new Compartment();
const wrappingConf = new Compartment();
const contentAttributesConf = new Compartment();
const readOnlyConf = new Compartment();
const externalSync = Annotation.define<boolean>();

type EditorCallbacks = {
  onChange: (text: string, undoRedo?: true) => void;
  onSave: () => void;
  onScroll: (top: number) => void;
};

const editorCallbacks = Facet.define<EditorCallbacks, EditorCallbacks>({
  combine: (values) => values[0]!,
});
const callbacksConf = new Compartment();

type EditorOptions = {
  value: string;
  filename: string | undefined;
  wordWrap: boolean;
  readOnly: boolean;
  ariaLabel: string;
  placeholderText: string;
};

type EditorHandlers = {
  onChange: EditorCallbacks['onChange'];
  onSave: () => void;
  finishComposition: () => void;
  onState: (view: EditorView) => void;
};

type EditorSnapshot = {
  canUndo: boolean;
  canRedo: boolean;
  selection: { view: EditorView; from: number; to: number } | null;
};

function snapshotOf(view: EditorView): EditorSnapshot {
  const { state } = view;
  const { from, to } = state.selection.main;
  return {
    canUndo: undoDepth(state) > 0,
    canRedo: redoDepth(state) > 0,
    selection:
      view.hasFocus && from < to && state.doc.sliceString(from, to).trim()
        ? { view, from, to }
        : null,
  };
}

function selectionBounds({ view, from, to }: NonNullable<EditorSnapshot['selection']>): DOMRect {
  const visible = view.visibleRanges;
  const first = visible.find((range) => range.to > from);
  const last = visible.findLast((range) => range.from < to);
  if (!first || !last || first.from >= to) return new DOMRect(-1, -1);
  const start = view.domAtPos(Math.max(from, first.from), 1);
  const end = view.domAtPos(Math.min(to, last.to), -1);
  const range = view.dom.ownerDocument.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  return range.getBoundingClientRect();
}

type EditorSession = { state: EditorState; scrollTop: number };

const sessions = new Map<string, EditorSession>();
const noScroll = () => 0;
const handlers = new Map<string, EditorHandlers>();

export function replaceDocument(current: string, next: string) {
  let from = 0;
  while (from < current.length && from < next.length && current[from] === next[from]) from += 1;
  let currentEnd = current.length;
  let nextEnd = next.length;
  while (currentEnd > from && nextEnd > from && current[currentEnd - 1] === next[nextEnd - 1]) {
    currentEnd -= 1;
    nextEnd -= 1;
  }
  return { from, to: currentEnd, insert: next.slice(from, nextEnd) };
}

export function lineSeparatorOf(text: string): '\r\n' | '\n' {
  const first = text.indexOf('\n');
  return first > 0 && text[first - 1] === '\r' ? '\r\n' : '\n';
}

function languageForFilename(filename: string | undefined): ResolvedLanguage {
  if (!filename) return { kind: 'markdown' };
  if (formatByName(filename) === 'markdown') return { kind: 'markdown' };
  const language = LanguageDescription.matchFilename(languages, filename);
  return language ? { kind: 'code', language } : { kind: 'text' };
}

export function MarkdownEditor({
  value,
  filename,
  onChange,
  onSave,
  onScroll,
  initialScroll = noScroll,
  placeholderText = i18nT('document.start_recording'),
  lineNumbers: showLineNumbers = true,
  ariaLabel = i18nT('document.note_editor'),
  saveOnBlur = true,
  editorStateKey,
  readOnly = false,
  extensions: extraExtensions = [],
  alwaysWrap = false,
  toolbar,
  findKey,
  onRequestChange,
}: {
  value: string;
  filename?: string;
  onChange: EditorCallbacks['onChange'];
  onSave: () => void;
  onScroll: (top: number) => void;
  initialScroll?: () => number;
  placeholderText?: string;
  lineNumbers?: boolean;
  ariaLabel?: string;
  saveOnBlur?: boolean;
  editorStateKey?: string;
  readOnly?: boolean;
  extensions?: Extension[];
  alwaysWrap?: boolean;
  toolbar?: (controls: ReactNode, find: DocumentFind | undefined) => ReactNode;
  findKey?: string;
  onRequestChange?: (selection: MarkdownSelection) => void;
}) {
  const scrollbarRef = useRef<HTMLDivElement | null>(null);
  const editor = useRef<{
    view: EditorView;
    replaceText: (text: string) => void;
    options: EditorOptions | null;
  } | null>(null);
  const generatedKey = useId();
  const [instanceKey] = useState(editorStateKey ?? generatedKey);
  const [snapshot, setSnapshot] = useState<EditorSnapshot | null>(null);
  const wordWrap = useEditorSettings((state) => state.wordWrap) || alwaysWrap;
  const callbacks = { onChange, onSave, onScroll };
  const findSession = useFindStore((state) => (findKey ? state.sessions[findKey] : undefined));
  const findSearch = useFindStore((state) => state.search);
  const [findTarget, setFindTarget] = useState<FindTarget | null>(null);
  const find =
    findKey &&
    documentFind(
      findKey,
      findSession,
      findSearch,
      lineSeparatorOf(value) === '\r\n' ? value.replaceAll('\r\n', '\n') : value,
      findTarget && readOnly
        ? { selection: findTarget.selection, focus: findTarget.focus }
        : findTarget,
    );
  const [attachEditor] = useState(() => (element: HTMLDivElement | null) => {
    if (!element) return;
    const initial = languageForFilename(filename);
    const persistent = editorStateKey !== undefined;
    const transient: { current?: EditorSession } = {};
    const previous = persistent ? sessions.get(instanceKey) : undefined;
    const extensions: Extension[] = [
      EditorState.lineSeparator.of(lineSeparatorOf(value)),
      history(),
      callbacksConf.of(editorCallbacks.of(callbacks)),
      languageConf.of(
        initial.kind === 'markdown'
          ? markdown({ base: markdownLanguage, codeLanguages: languages })
          : [],
      ),
      syntaxHighlighting(markdownHighlightStyle),
      readOnlyConf.of(EditorState.readOnly.of(readOnly)),
      ...extraExtensions,
      ...(showLineNumbers ? [lineNumbers()] : []),
      wrappingConf.of(wordWrap ? EditorView.lineWrapping : []),
      EditorView.editorAttributes.of({ class: 'cm-source-file' }),
      codeIndentGuides,
      placeholderConf.of(placeholder(placeholderText)),
      findHighlights,
      keymap.of([
        ...markdownKeymap,
        {
          key: 'Mod-s',
          run: () => {
            handlers.get(instanceKey)?.onSave();
            return true;
          },
        },
        {
          key: 'Mod-Enter',
          run: () => {
            handlers.get(instanceKey)?.onSave();
            return true;
          },
        },
        ...editorSearchKeymap,
        ...defaultKeymap,
        ...historyKeymap,
        indentWithTab,
      ]),
      editorTheme,
      syntaxHighlighting(codeHighlightStyle),
      contentAttributesConf.of(
        EditorView.contentAttributes.of({
          spellcheck: 'false',
          'aria-label': ariaLabel,
        }),
      ),
      EditorView.updateListener.of((update) => {
        const session = sessions.get(instanceKey) ?? transient.current;
        if (session) session.state = update.state;
        if (update.docChanged || update.selectionSet || update.focusChanged)
          handlers.get(instanceKey)?.onState(update.view);
        if (
          update.docChanged &&
          !update.transactions.some((transaction) => transaction.annotation(externalSync))
        ) {
          const handler = handlers.get(instanceKey);
          const text = update.state.sliceDoc();
          if (
            update.transactions.every(
              (transaction) =>
                !transaction.docChanged ||
                transaction.isUserEvent('undo') ||
                transaction.isUserEvent('redo'),
            )
          )
            handler?.onChange(text, true);
          else handler?.onChange(text);
        }
      }),
      EditorView.domEventHandlers({
        blur: () => {
          if (saveOnBlur) handlers.get(instanceKey)?.onSave();
          return false;
        },
        compositionend: () => {
          handlers.get(instanceKey)?.finishComposition();
          return false;
        },
      }),
    ];

    let state = previous?.state;
    if (!state) state = EditorState.create({ doc: value, extensions });
    else if (state.sliceDoc() !== value)
      state = state.update({
        changes: replaceDocument(state.sliceDoc(), value),
        annotations: [externalSync.of(true), Transaction.addToHistory.of(false)],
      }).state;
    const session: EditorSession = { state, scrollTop: previous?.scrollTop ?? initialScroll() };
    transient.current = session;
    if (persistent) sessions.set(instanceKey, session);
    const current = new EditorView({ parent: element, state });
    const scrollbars = connectCodeScrollbars(
      [current.scrollDOM],
      [scrollbarRef.current!],
      '.cm-gutters-before',
      '.cm-content',
    );
    let pendingText: string | null = null;
    let compositionFrame = 0;
    const replaceText = (next: string) => {
      const text = current.state.sliceDoc();
      if (next === text) {
        pendingText = null;
        return;
      }
      if (current.compositionStarted) {
        pendingText = next;
        return;
      }
      pendingText = null;
      current.dispatch({
        changes: replaceDocument(text, next),
        annotations: [externalSync.of(true), Transaction.addToHistory.of(false)],
      });
    };
    current.scrollDOM.scrollTop = session.scrollTop;
    const handleScroll = () => {
      session.scrollTop = current.scrollDOM.scrollTop;
      current.state.facet(editorCallbacks).onScroll(session.scrollTop);
    };
    const boundHandlers: EditorHandlers = {
      onChange: (...change) => {
        pendingText = null;
        current.state.facet(editorCallbacks).onChange(...change);
      },
      onSave: () => current.state.facet(editorCallbacks).onSave(),
      finishComposition: () => {
        cancelAnimationFrame(compositionFrame);
        compositionFrame = requestAnimationFrame(() => {
          if (pendingText !== null) replaceText(pendingText);
        });
      },
      onState: (view) => setSnapshot(snapshotOf(view)),
    };
    handlers.set(instanceKey, boundHandlers);
    current.scrollDOM.addEventListener('scroll', handleScroll);
    editor.current = { view: current, replaceText, options: null };
    setSnapshot(snapshotOf(current));
    setFindTarget(editorFindTarget(current));
    return () => {
      scrollbars.disconnect();
      if (!persistent || sessions.get(instanceKey) === session) {
        session.state = current.state;
        session.scrollTop = current.scrollDOM.scrollTop;
      }
      current.scrollDOM.removeEventListener('scroll', handleScroll);
      current.destroy();
      editor.current = null;
      cancelAnimationFrame(compositionFrame);
      if (handlers.get(instanceKey) === boundHandlers) handlers.delete(instanceKey);
    };
  });
  const syncEditor = (element: HTMLDivElement | null) => {
    const mounted = editor.current;
    if (!element || !mounted) return;
    const { view: current, options: previous } = mounted;
    mounted.options = { value, filename, wordWrap, readOnly, ariaLabel, placeholderText };
    const effects = [];
    if (current.state.facet(editorCallbacks) !== callbacks)
      effects.push(callbacksConf.reconfigure(editorCallbacks.of(callbacks)));
    if (previous?.wordWrap !== wordWrap)
      effects.push(wrappingConf.reconfigure(wordWrap ? EditorView.lineWrapping : []));
    if (previous?.readOnly !== readOnly)
      effects.push(readOnlyConf.reconfigure(EditorState.readOnly.of(readOnly)));
    if (previous?.ariaLabel !== ariaLabel)
      effects.push(
        contentAttributesConf.reconfigure(
          EditorView.contentAttributes.of({ spellcheck: 'false', 'aria-label': ariaLabel }),
        ),
      );
    if (previous?.placeholderText !== placeholderText)
      effects.push(placeholderConf.reconfigure(placeholder(placeholderText)));
    if (!previous || previous.filename !== filename) {
      const resolved = languageForFilename(filename);
      effects.push(
        languageConf.reconfigure(
          resolved.kind === 'markdown'
            ? markdown({ base: markdownLanguage, codeLanguages: languages })
            : [],
        ),
      );
      if (resolved.kind === 'code')
        void resolved.language.load().then((support) => {
          if (editor.current === mounted && mounted.options?.filename === filename)
            current.dispatch({ effects: languageConf.reconfigure(support) });
        });
    }
    if (effects.length) current.dispatch({ effects });
    if (previous?.value !== value) mounted.replaceText(value);
    syncFind(current, find ? find.resolved : null);
  };
  const run = (command?: (view: EditorView) => unknown) => {
    const view = editor.current?.view;
    if (!view) return;
    view.focus();
    command?.(view);
  };
  const copy = () => {
    const text = editor.current?.view.state.sliceDoc() ?? value;
    navigator.clipboard.writeText(text).catch((cause: unknown) =>
      showToast({
        variant: 'error',
        title: i18nT('document.copy_failed'),
        description: errorMessage(cause),
      }),
    );
  };
  const selection = snapshot?.selection;
  return (
    <div
      ref={syncEditor}
      data-code-scroll-surface=""
      className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      <CodeScrollbar ref={scrollbarRef} className="absolute inset-x-0 bottom-0 z-raised" />
      {toolbar?.(
        <>
          <DocumentToolbarButton label={i18nT('document.copy_full_text')} onClick={copy}>
            <Copy />
          </DocumentToolbarButton>
          {!readOnly && (
            <>
              <DocumentToolbarDivider />
              <DocumentToolbarButton
                label={i18nT('document.cancel_2')}
                disabled={!snapshot?.canUndo}
                onClick={() => run(undo)}
              >
                <Undo />
              </DocumentToolbarButton>
              <DocumentToolbarButton
                label={i18nT('document.redo')}
                disabled={!snapshot?.canRedo}
                onClick={() => run(redo)}
              >
                <Redo />
              </DocumentToolbarButton>
            </>
          )}
        </>,
        find ? find.toolbar : undefined,
      )}
      <div ref={attachEditor} className="min-h-0 w-full flex-1 overflow-hidden" />
      {selection && onRequestChange && (
        <SelectionToolbar
          anchor={{
            current: { getBoundingClientRect: () => selectionBounds(selection) },
          }}
          visible
          onRequestChange={() => {
            const {
              view: { state },
              from,
              to,
            } = selection;
            const start = state.sliceDoc(0, from).length;
            onRequestChange({ start, end: start + state.sliceDoc(from, to).length });
            setSnapshot((previous) => previous && { ...previous, selection: null });
          }}
        />
      )}
    </div>
  );
}
