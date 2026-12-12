import { useRef, useState, type RefObject } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FolderIcon } from '@heroicons/react/24/outline';
import {
  defaultKeymap,
  history,
  historyKeymap,
  insertNewlineAndIndent,
  invertedEffects,
} from '@codemirror/commands';
import { insertNewlineContinueMarkup, markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { syntaxHighlighting } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import {
  Compartment,
  type ChangeDesc,
  ChangeSet,
  MapMode,
  EditorState,
  Facet,
  Prec,
  StateEffect,
  StateField,
  Transaction,
  type Range,
} from '@codemirror/state';
import {
  Decoration,
  EditorView,
  keymap,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';
import { cn } from '../../../../ui/cn';
import { FileIcon } from '../../../../ui/FileIcon';
import { findSessionCommand } from '../../../../core/protocol/agent';
import {
  CHAT_TOKEN_CHARACTER,
  chatInputLabel,
  chatTokenSliceSchema,
  type ChatToken,
  type ChatTokenPosition,
} from '../../../../core/protocol/chat-input';
import { codeHighlightStyle, markdownHighlightStyle } from '../../../document/view';
import type { ChatReference } from './drafts';
import { matchReferenceTokens } from './reference-tokens';
import { PromptToken } from './PromptToken';
import { composerLinks, type ComposerLink } from './composer-links';
import { ComposerLinkMenu } from './ComposerLinkMenu';
import type { InlineHint } from './command-arguments';
import { WebLinkIcon } from '../thread/WebLinkIcon';

type ComposerMenuApi = {
  onKey: (key: 'down' | 'up' | 'select' | 'close') => boolean;
};

type ComposerCallbacks = {
  onChange: (text: string, tokens: ChatTokenPosition[]) => void;
  onSend: () => void;
  onCaret: (text: string, caret: number) => void;
  onFiles: (files: File[]) => void;
  onDropHandled?: () => void;
  onMenuKey: ComposerMenuApi['onKey'];
  onLink: (target: LinkTarget) => void;
  onSelection: (head: number, docChanged: boolean) => void;
};

type LinkTarget = { link: ComposerLink; anchor: DOMRect };

const composerCallbacks = Facet.define<ComposerCallbacks, ComposerCallbacks>({
  combine: (values) => values[0]!,
});
const callbacksConf = new Compartment();
const handlers = (view: EditorView) => view.state.facet(composerCallbacks);

export type ComposerEditorHandle = {
  focus: () => void;
  insertAt: (pos: number, text: string) => void;
  replaceWithToken: (from: number, to: number, token: ChatToken) => void;
  replaceRange: (from: number, to: number, text: string) => void;
  selectionStart: () => number;
};

type ReferenceOptions = {
  files: ChatReference[];
};

const noTokens: ChatTokenPosition[] = [];
const tokenClipboardType = 'application/x-delion-chat-input';
const setTokens = StateEffect.define<ChatTokenPosition[]>({ map: mapTokens });
function mapTokens(tokens: ChatTokenPosition[], changes: ChangeDesc) {
  return tokens.flatMap((item) => {
    const at = changes.mapPos(item.at, 1, MapMode.TrackAfter);
    return at === null ? [] : [{ ...item, at }];
  });
}
const tokenField = StateField.define<ChatTokenPosition[]>({
  create: () => noTokens,
  update: (value, tr) => {
    for (const effect of tr.effects) if (effect.is(setTokens)) return effect.value;
    return tr.docChanged ? mapTokens(value, tr.changes) : value;
  },
});

function copyTokens(event: ClipboardEvent, view: EditorView, cut: boolean) {
  const { from, to } = view.state.selection.main;
  const tokens = view.state
    .field(tokenField)
    .filter(({ at }) => at >= from && at < to)
    .map((item) => ({ ...item, at: item.at - from }));
  if (!tokens.length || !event.clipboardData) return false;
  const text = view.state.doc.sliceString(from, to);
  event.clipboardData.setData('text/plain', chatInputLabel(text, tokens));
  event.clipboardData.setData(tokenClipboardType, JSON.stringify({ text, tokens }));
  event.preventDefault();
  if (cut) view.dispatch({ changes: { from, to, insert: '' }, userEvent: 'delete.cut' });
  return true;
}
const setReferenceOptions = StateEffect.define<ReferenceOptions>();
const referenceField = StateField.define<ReferenceOptions>({
  create: () => ({ files: [] }),
  update: (value, tr) => {
    for (const effect of tr.effects) if (effect.is(setReferenceOptions)) return effect.value;
    return value;
  },
});

const setInlineHint = StateEffect.define<InlineHint | null>();

class InlineHintWidget extends WidgetType {
  constructor(readonly hint: string) {
    super();
  }
  eq(other: InlineHintWidget) {
    return other.hint === this.hint;
  }
  toDOM() {
    const span = document.createElement('span');
    span.className = 'pointer-events-none select-none text-ink-2';
    span.setAttribute('aria-hidden', 'true');
    span.textContent = this.hint;
    return span;
  }
}

const inlineHintField = StateField.define<InlineHint | null>({
  create: () => null,
  update: (value, tr) => {
    for (const effect of tr.effects) if (effect.is(setInlineHint)) return effect.value;
    return tr.docChanged ? null : value;
  },
  provide: (field) =>
    EditorView.decorations.compute(['doc', field], (state) => {
      const hint = state.field(field);
      return hint
        ? Decoration.set(
            Decoration.widget({ widget: new InlineHintWidget(hint.text), side: 1 }).range(
              state.doc.length,
            ),
          )
        : Decoration.none;
    }),
});

function completeInlineHint(view: EditorView) {
  const hint = view.state.field(inlineHintField);
  if (!hint?.completable) return false;
  const end = view.state.doc.length;
  view.dispatch({
    changes: { from: end, insert: hint.text },
    selection: { anchor: end + hint.text.length },
    scrollIntoView: true,
  });
  return true;
}

const SESSION_ICON_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
  'stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>';

class ReferenceIconWidget extends WidgetType {
  constructor(
    readonly title: string,
    readonly session = false,
  ) {
    super();
  }
  eq(other: ReferenceIconWidget) {
    return other.title === this.title && other.session === this.session;
  }
  toDOM() {
    const span = document.createElement('span');
    span.className = 'delion-ref-icon';
    span.setAttribute('aria-hidden', 'true');
    span.title = this.title;
    span.innerHTML = this.session
      ? SESSION_ICON_SVG
      : renderToStaticMarkup(
          this.title.endsWith('/') ? (
            <FolderIcon className="size-4 text-accent-ink" />
          ) : (
            <FileIcon className="size-4 text-accent-ink" path={this.title} />
          ),
        );
    return span;
  }
}

class WebIconWidget extends WidgetType {
  constructor(readonly url: string) {
    super();
  }
  eq(other: WebIconWidget) {
    return other.url === this.url;
  }
  toDOM() {
    const span = document.createElement('span');
    span.className = 'delion-ref-icon cm-web-link';
    span.setAttribute('aria-hidden', 'true');
    span.innerHTML = renderToStaticMarkup(
      <WebLinkIcon className="text-accent-ink" url={this.url} />,
    );
    return span;
  }
}

class PromptTokenWidget extends WidgetType {
  constructor(readonly token: ChatToken) {
    super();
  }

  eq(other: PromptTokenWidget) {
    return JSON.stringify(this.token) === JSON.stringify(other.token);
  }

  toDOM() {
    const chip = document.createElement('span');
    chip.className = 'delion-prompt-token select-none';
    chip.innerHTML = renderToStaticMarkup(<PromptToken token={this.token} />);
    return chip;
  }
}
const atomicReference = Decoration.mark({});
const linkText = Decoration.mark({ class: 'cm-ref-name cm-web-link' });
const urlText = Decoration.mark({ class: 'cm-ref-name cm-web-link cm-web-url' });
const hiddenSyntax = Decoration.replace({});

function referenceDecorations(view: EditorView): {
  decorations: DecorationSet;
  atomic: DecorationSet;
  links: ComposerLink[];
} {
  const options = view.state.field(referenceField);
  const source = view.state.doc.toString();
  const ranges: Range<Decoration>[] = [];
  const references = matchReferenceTokens(source, options.files);
  for (const token of references) {
    const { start, end, ref } = token;
    const directory = !ref.session && ref.title.endsWith('/');
    const path = directory ? ref.title.slice(0, -1) : ref.title;
    const split = ref.session ? -1 : path.lastIndexOf('/');
    const nameStart = start + 1 + (split < 0 ? 0 : split + 1);
    const nameEnd = directory && end - 1 > nameStart ? end - 1 : end;
    ranges.push(
      Decoration.mark({ class: 'cm-ref-lead' }).range(start, Math.min(nameStart + 1, end)),
      Decoration.replace({ widget: new ReferenceIconWidget(ref.title, ref.session) }).range(
        start,
        nameStart,
      ),
      Decoration.mark({ attributes: { title: ref.title }, class: 'cm-ref-name' }).range(
        nameStart,
        nameEnd,
      ),
    );
    if (nameEnd < end) ranges.push(Decoration.replace({}).range(nameEnd, end));
  }
  const tokens = view.state.field(tokenField);
  for (const { at, token } of tokens) {
    const widget = new PromptTokenWidget(token);
    ranges.push(Decoration.replace({ widget }).range(at, at + 1));
  }
  const taken: [number, number][] = [
    ...references.map(({ start, end }): [number, number] => [start, end]),
    ...tokens.map(({ at }): [number, number] => [at, at + 1]),
  ];
  const links = composerLinks(view.state, taken);
  const hidden: [number, number][] = [];
  for (const link of links) {
    const lead = Math.min(link.textFrom + 1, link.textTo);
    if (link.textFrom === link.from)
      ranges.push(
        Decoration.widget({ widget: new WebIconWidget(link.url), side: 1 }).range(link.from),
      );
    else {
      ranges.push(
        Decoration.replace({ widget: new WebIconWidget(link.url) }).range(link.from, link.textFrom),
        hiddenSyntax.range(link.textTo, link.to),
      );
      hidden.push([link.from, link.textFrom], [link.textTo, link.to]);
    }
    ranges.push(
      Decoration.mark({ class: 'cm-ref-lead' }).range(link.from, lead),
      (link.text === link.url ? urlText : linkText).range(link.textFrom, link.textTo),
    );
  }
  return {
    decorations: Decoration.set(ranges, true),
    atomic: Decoration.set(
      [...taken, ...hidden].map(([from, to]) => atomicReference.range(from, to)),
      true,
    ),
    links,
  };
}

const referencePlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    atomic: DecorationSet;
    links: ComposerLink[];
    constructor(view: EditorView) {
      ({
        decorations: this.decorations,
        atomic: this.atomic,
        links: this.links,
      } = referenceDecorations(view));
    }
    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.viewportChanged ||
        update.transactions.some((tr) =>
          tr.effects.some((effect) => effect.is(setReferenceOptions) || effect.is(setTokens)),
        )
      )
        ({
          decorations: this.decorations,
          atomic: this.atomic,
          links: this.links,
        } = referenceDecorations(update.view));
    }
  },
  {
    decorations: (value) => value.decorations,
    provide: (plugin) =>
      EditorView.atomicRanges.of((view) => view.plugin(plugin)?.atomic ?? Decoration.none),
  },
);

const composerTheme = EditorView.theme({
  '&': { fontSize: 'inherit', backgroundColor: 'transparent' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': {
    fontFamily: 'inherit',
    lineHeight: 'inherit',
    overflowY: 'auto',
    maxHeight: 'min(14rem, 38vh)',
    padding: '0',
  },
  '.cm-content': { caretColor: 'inherit', padding: '0' },
  '.cm-line': { padding: '0' },
  '.delion-prompt-token::selection, .delion-prompt-token *::selection': {
    backgroundColor: 'transparent',
    color: 'inherit',
  },
  '.cm-ref-lead': { whiteSpace: 'nowrap' },
  '.cm-ref-name': { color: 'var(--accent-ink)', fontWeight: 600 },
  '.cm-web-link': { cursor: 'pointer' },
  '.cm-web-link *': { color: 'inherit', textDecoration: 'none' },
  '.cm-web-url': { wordBreak: 'break-all' },
  '.delion-ref-icon': {
    display: 'inline-flex',
    alignItems: 'center',
    marginLeft: '0.125rem',
    marginRight: '0.125rem',
    color: 'var(--accent-ink)',
    verticalAlign: '-0.375em',
  },
  '.delion-ref-icon svg': { width: '1.25rem', height: '1.25rem' },
});

function filesFromTransfer(transfer: DataTransfer | null): File[] {
  if (!transfer) return [];
  const files: File[] = [];
  for (const item of transfer.items) {
    if (item.kind !== 'file') continue;
    const file = item.getAsFile();
    if (file) files.push(file);
  }
  return files;
}

export function ComposerEditor({
  autoFocus = false,
  inlineHint = null,
  sessionCommands = false,
  value,
  onChange,
  onSend,
  onCaret,
  onFiles,
  onDropHandled,
  menu,
  menuAria,
  placeholderText,
  handleRef,
  className,
  referenceOptions,
  tokens = noTokens,
}: {
  autoFocus?: boolean;
  inlineHint?: InlineHint | null;
  sessionCommands?: boolean;
  value: string;
  onChange: (text: string, tokens: ChatTokenPosition[]) => void;
  onSend: () => void;
  onCaret: (text: string, caret: number) => void;
  onFiles: (files: File[]) => void;
  onDropHandled?: () => void;
  menu: ComposerMenuApi;
  menuAria?: { open: boolean; listId: string; activeId: string | null };
  placeholderText: string;
  handleRef: RefObject<ComposerEditorHandle | null>;
  className?: string;
  referenceOptions: ChatReference[];
  tokens?: ChatTokenPosition[];
}) {
  const view = useRef<EditorView | null>(null);
  const [linkTarget, setLinkTarget] = useState<LinkTarget | null>(null);
  const callbacks: ComposerCallbacks = {
    onChange,
    onSend,
    onCaret,
    onFiles,
    onDropHandled,
    onMenuKey: menu.onKey,
    onLink: setLinkTarget,
    onSelection: (head, docChanged) =>
      setLinkTarget((current) =>
        current && !docChanged && head >= current.link.from && head <= current.link.to
          ? current
          : null,
      ),
  };
  const [attachEditor] = useState(() => (element: HTMLDivElement | null) => {
    if (!element) return;
    const current = new EditorView({
      parent: element,
      state: EditorState.create({
        doc: value,
        extensions: [
          history(),
          tokenField.init(() => tokens),
          invertedEffects.of((tr) =>
            tr.docChanged || tr.effects.some((effect) => effect.is(setTokens))
              ? [setTokens.of(tr.startState.field(tokenField))]
              : [],
          ),
          callbacksConf.of(composerCallbacks.of(callbacks)),
          markdown({
            base: markdownLanguage,
            codeLanguages: languages,
            extensions: { remove: ['Autolink'] },
          }),
          EditorView.lineWrapping,
          referenceField,
          referencePlugin,
          inlineHintField,
          sessionCommands
            ? EditorState.transactionFilter.of((transaction) => {
                if (
                  !transaction.docChanged ||
                  !transaction.isUserEvent('input') ||
                  transaction.isUserEvent('input.type.compose')
                )
                  return transaction;
                const match = /^(\s*\/)(\S+)(?=\s)/.exec(transaction.newDoc.line(1).text);
                if (!match) return transaction;
                const prefix = match[1]!;
                const input = match[2]!;
                const command = findSessionCommand(input);
                return command && command.label !== input
                  ? [
                      transaction,
                      {
                        changes: {
                          from: prefix.length,
                          to: match[0].length,
                          insert: command.label,
                        },
                        sequential: true,
                      },
                    ]
                  : transaction;
              })
            : [],
          Prec.highest(
            keymap.of([
              { key: 'ArrowDown', run: (target) => handlers(target).onMenuKey('down') },
              { key: 'ArrowUp', run: (target) => handlers(target).onMenuKey('up') },
              { key: 'Escape', run: (target) => handlers(target).onMenuKey('close') },
              {
                key: 'Tab',
                run: (target) => handlers(target).onMenuKey('select') || completeInlineHint(target),
              },
              {
                key: 'Enter',
                run: (target) => {
                  if (target.compositionStarted) return false;
                  if (handlers(target).onMenuKey('select')) return true;
                  handlers(target).onSend();
                  return true;
                },
              },
              { key: 'Shift-Enter', run: insertNewlineContinueMarkup },
              { key: 'Shift-Enter', run: insertNewlineAndIndent },
            ]),
          ),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          composerTheme,
          syntaxHighlighting(codeHighlightStyle),
          syntaxHighlighting(markdownHighlightStyle),
          EditorView.contentAttributes.of({ 'aria-label': '发送给助手', spellcheck: 'false' }),
          EditorView.updateListener.of((update) => {
            if (
              update.docChanged ||
              update.transactions.some((tr) => tr.effects.some((effect) => effect.is(setTokens)))
            )
              handlers(update.view).onChange(
                update.state.doc.toString(),
                update.state.field(tokenField),
              );
            if (update.docChanged || update.selectionSet) {
              handlers(update.view).onCaret(
                update.state.doc.toString(),
                update.state.selection.main.head,
              );
              handlers(update.view).onSelection(
                update.state.selection.main.head,
                update.docChanged,
              );
            }
          }),
          EditorView.domEventHandlers({
            copy: (event, target) => copyTokens(event, target, false),
            cut: (event, target) => copyTokens(event, target, true),
            click: (event, target) => {
              const element =
                event.target instanceof Element && event.target.closest('.cm-web-link');
              const { head, empty } = target.state.selection.main;
              const link = target
                .plugin(referencePlugin)
                ?.links.find(({ from, to }) => head >= from && head <= to);
              if (!element || !empty || !link) return false;
              handlers(target).onLink({
                link,
                anchor: element.getClientRects()[0] ?? element.getBoundingClientRect(),
              });
              return false;
            },
            paste: (event, target) => {
              const files = filesFromTransfer(event.clipboardData);
              if (files.length) {
                event.preventDefault();
                handlers(target).onFiles(files);
                return true;
              }
              const native = event.clipboardData?.getData(tokenClipboardType);
              if (!native) return false;
              let parsed: ReturnType<typeof chatTokenSliceSchema.safeParse>;
              try {
                parsed = chatTokenSliceSchema.safeParse(JSON.parse(native));
              } catch {
                return false;
              }
              if (!parsed.success) return false;
              event.preventDefault();
              const { from, to } = target.state.selection.main;
              const changes = ChangeSet.of(
                { from, to, insert: parsed.data.text },
                target.state.doc.length,
              );
              const next = [
                ...mapTokens(target.state.field(tokenField), changes),
                ...parsed.data.tokens.map((item) => ({ ...item, at: item.at + from })),
              ].sort((a, b) => a.at - b.at);
              target.dispatch({
                changes,
                effects: setTokens.of(next),
                selection: { anchor: from + parsed.data.text.length },
                userEvent: 'input.paste',
              });
              return true;
            },
            drop: (event, target) => {
              const files = filesFromTransfer(event.dataTransfer);
              if (!files.length) return false;
              event.preventDefault();
              event.stopPropagation();
              handlers(target).onFiles(files);
              handlers(target).onDropHandled?.();
              return true;
            },
          }),
        ],
      }),
    });
    view.current = current;
    handleRef.current = {
      focus: () => current.focus(),
      insertAt: (pos, text) =>
        current.dispatch({
          changes: { from: pos, to: pos, insert: text },
          selection: { anchor: pos + text.length },
          scrollIntoView: true,
        }),
      replaceWithToken: (from, to, token) => {
        const prefix =
          from > 0 && !/\s/.test(current.state.doc.sliceString(from - 1, from)) ? ' ' : '';
        const insert = `${prefix}${CHAT_TOKEN_CHARACTER} `;
        const changes = ChangeSet.of({ from, to, insert }, current.state.doc.length);
        const next = [
          ...mapTokens(current.state.field(tokenField), changes),
          { at: from + prefix.length, token },
        ].sort((a, b) => a.at - b.at);
        current.dispatch({
          changes,
          effects: setTokens.of(next),
          selection: { anchor: from + insert.length },
          scrollIntoView: true,
        });
      },
      replaceRange: (from, to, text) =>
        current.dispatch({
          changes: { from, to, insert: text },
          selection: { anchor: from + text.length },
          scrollIntoView: true,
        }),
      selectionStart: () => current.state.selection.main.head,
    };
    if (autoFocus) current.focus();
    return () => {
      handleRef.current = null;
      view.current = null;
      current.destroy();
    };
  });
  const menuAriaOpen = menuAria?.open ?? false;
  const menuAriaListId = menuAria?.listId ?? '';
  const menuAriaActiveId = menuAria?.activeId ?? null;
  const syncEditor = (element: HTMLDivElement | null) => {
    const current = view.current;
    if (!element || !current) return;
    if (handlers(current) !== callbacks)
      current.dispatch({ effects: callbacksConf.reconfigure(composerCallbacks.of(callbacks)) });
    if (
      !current.compositionStarted &&
      (value !== current.state.doc.toString() || tokens !== current.state.field(tokenField))
    )
      current.dispatch({
        ...(value !== current.state.doc.toString() && {
          changes: { from: 0, to: current.state.doc.length, insert: value },
        }),
        effects: setTokens.of(tokens),
        annotations: Transaction.addToHistory.of(false),
      });
    const shownHint = current.state.field(inlineHintField);
    if (shownHint?.text !== inlineHint?.text || shownHint?.completable !== inlineHint?.completable)
      current.dispatch({ effects: setInlineHint.of(inlineHint) });
    const options = current.state.field(referenceField);
    if (options.files !== referenceOptions)
      current.dispatch({
        effects: setReferenceOptions.of({
          files: referenceOptions,
        }),
      });
    const content = current.contentDOM;
    content.setAttribute('role', 'combobox');
    content.setAttribute('aria-expanded', String(menuAriaOpen));
    content.setAttribute('aria-controls', menuAriaListId);
    if (menuAriaOpen && menuAriaActiveId)
      content.setAttribute('aria-activedescendant', menuAriaActiveId);
    else content.removeAttribute('aria-activedescendant');
  };
  const empty = value.length === 0;
  return (
    <div ref={syncEditor} className={cn('text-ui-body touch:text-ui-input-touch', className)}>
      <div className="relative" ref={attachEditor}>
        {empty && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 select-none truncate text-ink-2"
          >
            {placeholderText}
          </div>
        )}
      </div>
      {linkTarget && (
        <ComposerLinkMenu
          anchor={linkTarget.anchor}
          key={`${linkTarget.link.from}:${linkTarget.link.to}`}
          link={linkTarget.link}
          onClose={() => setLinkTarget(null)}
          onReplace={(insert) => {
            const current = view.current;
            const { from, to } = linkTarget.link;
            setLinkTarget(null);
            current?.dispatch({
              changes: { from, to, insert },
              selection: { anchor: from + insert.length },
            });
            current?.focus();
          }}
        />
      )}
    </div>
  );
}
