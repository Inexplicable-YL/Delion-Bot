import { useRef, useState, type RefObject } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  defaultKeymap,
  history,
  historyKeymap,
  insertNewlineAndIndent,
} from '@codemirror/commands';
import { insertNewlineContinueMarkup, markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { syntaxHighlighting } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import {
  Compartment,
  EditorState,
  Facet,
  Prec,
  StateEffect,
  StateField,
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
import type { ConnectorApp } from '../../../connectors/view';
import { codeHighlightStyle, markdownHighlightStyle } from '../../../document/view';
import type { ChatReference } from './drafts';
import { matchReferenceTokens } from './reference-tokens';
import { matchConnectorPrompts } from './connector-tokens';
import { matchSkillPrompts, type SkillOption } from './skill-tokens';
import { builtinSkillIcon, skillTokenMarkClass } from './SkillIcon';
import { composerLinks, type ComposerLink } from './composer-links';
import { ComposerLinkMenu } from './ComposerLinkMenu';
import type { InlineHint } from './command-arguments';
import { WebLinkIcon } from '../thread/WebLinkIcon';

type ComposerMenuApi = {
  onKey: (key: 'down' | 'up' | 'select' | 'close') => boolean;
};

type ComposerCallbacks = {
  onChange: (text: string) => void;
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
  replaceRange: (from: number, to: number, text: string) => void;
  selectionStart: () => number;
};

type ReferenceOptions = {
  files: ChatReference[];
  connectors: readonly ConnectorApp[];
  skills: readonly SkillOption[];
};

const noConnectors: readonly ConnectorApp[] = [];
const noSkills: readonly SkillOption[] = [];
const setReferenceOptions = StateEffect.define<ReferenceOptions>();
const referenceField = StateField.define<ReferenceOptions>({
  create: () => ({ files: [], connectors: noConnectors, skills: noSkills }),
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
      : renderToStaticMarkup(<FileIcon className="size-4 text-accent-ink" path={this.title} />);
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

class ConnectorWidget extends WidgetType {
  constructor(readonly app: ConnectorApp) {
    super();
  }

  eq(other: ConnectorWidget) {
    return (
      this.app.slug === other.app.slug &&
      this.app.name === other.app.name &&
      this.app.logo === other.app.logo
    );
  }

  toDOM() {
    const chip = promptTokenChip(this.app.name, `${this.app.name} 连接器`);
    const image = document.createElement('img');
    image.className = 'size-4.5 shrink-0 object-contain';
    image.alt = '';
    image.draggable = false;
    image.src = this.app.logo;
    chip.append(image);
    return chip;
  }
}

class SkillWidget extends WidgetType {
  constructor(readonly skill: SkillOption) {
    super();
  }

  eq(other: SkillWidget) {
    return this.skill.name === other.skill.name && this.skill.origin === other.skill.origin;
  }

  toDOM() {
    const chip = promptTokenChip(this.skill.name, `${this.skill.name} 技能`);
    const mark = document.createElement('span');
    mark.className = skillTokenMarkClass;
    const icon = builtinSkillIcon(this.skill, 'size-4');
    if (icon) mark.innerHTML = renderToStaticMarkup(icon);
    else {
      mark.classList.add('delion-skill-initial');
      mark.dataset.initial = this.skill.name.charAt(0).toUpperCase();
    }
    chip.append(mark);
    return chip;
  }
}

function promptTokenChip(label: string, title: string) {
  const chip = document.createElement('span');
  chip.className =
    'delion-prompt-token me-1 inline-flex items-center gap-1 align-top font-semibold text-accent-ink select-none';
  chip.title = title;
  chip.dataset.tokenLabel = label;
  chip.setAttribute('role', 'img');
  chip.setAttribute('aria-label', title);
  return chip;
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
    const split = ref.session ? -1 : ref.title.lastIndexOf('/');
    const nameStart = start + 1 + (split < 0 ? 0 : split + 1);
    ranges.push(
      Decoration.mark({ class: 'cm-ref-lead' }).range(start, Math.min(nameStart + 1, end)),
      Decoration.replace({ widget: new ReferenceIconWidget(ref.title, ref.session) }).range(
        start,
        nameStart,
      ),
      Decoration.mark({ attributes: { title: ref.title }, class: 'cm-ref-name' }).range(
        nameStart,
        end,
      ),
    );
  }
  const connectors = matchConnectorPrompts(source, options.connectors);
  for (const { from, to, app } of connectors) {
    ranges.push(Decoration.replace({ widget: new ConnectorWidget(app) }).range(from, to));
  }
  const skills = matchSkillPrompts(source, options.skills);
  for (const { from, to, skill } of skills) {
    ranges.push(Decoration.replace({ widget: new SkillWidget(skill) }).range(from, to));
  }
  const taken: [number, number][] = [
    ...references.map(({ start, end }): [number, number] => [start, end]),
    ...[...connectors, ...skills].map(({ from, to }): [number, number] => [from, to]),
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
          tr.effects.some((effect) => effect.is(setReferenceOptions)),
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
  '.delion-prompt-token::after': { content: 'attr(data-token-label)' },
  '.delion-skill-initial::after': { content: 'attr(data-initial)' },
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
  inlineHint = null,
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
  connectorApps = noConnectors,
  skills = noSkills,
}: {
  inlineHint?: InlineHint | null;
  value: string;
  onChange: (text: string) => void;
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
  connectorApps?: readonly ConnectorApp[];
  skills?: readonly SkillOption[];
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
            if (update.docChanged) handlers(update.view).onChange(update.state.doc.toString());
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
              if (!files.length) return false;
              event.preventDefault();
              handlers(target).onFiles(files);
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
      replaceRange: (from, to, text) =>
        current.dispatch({
          changes: { from, to, insert: text },
          selection: { anchor: from + text.length },
          scrollIntoView: true,
        }),
      selectionStart: () => current.state.selection.main.head,
    };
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
    if (!current.compositionStarted && value !== current.state.doc.toString())
      current.dispatch({ changes: { from: 0, to: current.state.doc.length, insert: value } });
    const shownHint = current.state.field(inlineHintField);
    if (shownHint?.text !== inlineHint?.text || shownHint?.completable !== inlineHint?.completable)
      current.dispatch({ effects: setInlineHint.of(inlineHint) });
    const options = current.state.field(referenceField);
    if (
      options.files !== referenceOptions ||
      options.connectors !== connectorApps ||
      options.skills !== skills
    )
      current.dispatch({
        effects: setReferenceOptions.of({
          files: referenceOptions,
          connectors: connectorApps,
          skills,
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
