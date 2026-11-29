import { useRef, useState, type RefObject } from 'react';
import { MarkdownPreviewArticle } from './MarkdownPreviewArticle';
import { renderMarkdownPreview } from './markdown-preview';
import { replaceMarkdownSelection } from './markdown-source-edit';
import { markdownSourceMap, type MarkdownSelection } from './markdown-source-map';

export type { MarkdownSelection } from './markdown-source-map';
export type MarkdownPreviewSelection = MarkdownSelection & { range: Range };
export type MarkdownPreviewEditor = {
  commit: (text: string, selection: MarkdownSelection, apply?: (text: string) => void) => void;
};

export function MarkdownPreview({
  text,
  resolveImage,
  initialScroll,
  onScroll,
  onChange,
  onSelection,
  onToggleTask,
  onInsertImages,
  editorRef,
  findMatch,
}: {
  text: string;
  resolveImage: (src: string) => string;
  initialScroll: () => number;
  onScroll: (top: number) => void;
  onChange?: (text: string) => void;
  onSelection?: (selection: MarkdownPreviewSelection | null) => void;
  onToggleTask?: (marker: number, checked: boolean) => void;
  onInsertImages?: (files: File[]) => Promise<string>;
  editorRef?: RefObject<MarkdownPreviewEditor | null>;
  findMatch?: (MarkdownSelection & { reveal: number }) | null;
}) {
  const findStart = findMatch?.start;
  const findEnd = findMatch?.end;
  const findReveal = findMatch?.reveal;
  const pane = document.createElement('div');
  pane.append(
    renderMarkdownPreview(text, {
      resolveImage,
      editableTasks: !!onToggleTask,
      attributes: ['data-markdown-source'],
      decorate: (tokens) => {
        for (const [index, token] of tokens.entries()) {
          if (!token.map || token.hidden || token.nesting < 0 || token.type === 'inline') continue;
          const next = tokens[index + 1];
          if (next?.map && !next.hidden && next.nesting === 1 && token.type !== 'tr_open') continue;
          const map = next?.hidden && next.map ? next.map : token.map;
          const data = map.join(':');
          if (token.type === 'html_block') {
            token.content = token.content.replace(
              /^(\s*<[a-z][\w-]*)(?=[\s/>])/i,
              `$1 data-markdown-source="${data}"`,
            );
          } else {
            token.attrSet('data-markdown-source', data);
          }
        }
      },
    }),
  );
  if (onChange) {
    for (const node of pane.querySelectorAll(
      'input, math, summary, .markdown-alert-title, .markdown-mermaid-source',
    ))
      node.setAttribute('contenteditable', 'false');
    if (!pane.childElementCount && !text.trim()) {
      const paragraph = pane.appendChild(document.createElement('p'));
      paragraph.dataset.markdownCaret = String(text.length);
      paragraph.appendChild(document.createElement('br'));
    }
  }
  const html = pane.innerHTML;
  const attachedEditor = useRef({
    pending: null as { text: string; selection: MarkdownSelection } | null,
    composition: null as { selection: MarkdownSelection | undefined } | null,
    caret: null as { node: Node; offset: number; source: number } | null,
    selecting: false,
    source: '',
    findReveal,
  });
  const [restoreScroll] = useState(() => (element: HTMLDivElement | null) => {
    if (element) element.scrollTop = initialScroll();
  });

  return (
    <div
      ref={restoreScroll}
      className="min-h-0 flex-1 overflow-auto"
      onScroll={(event) => onScroll(event.currentTarget.scrollTop)}
      onClick={(event) => {
        const box = event.target;
        if (!onToggleTask || !(box instanceof HTMLInputElement)) return;
        if (box.dataset.markdownTaskLine === undefined) return;
        const line = Number(box.dataset.markdownTaskLine);
        const start = [
          0,
          ...Array.from(text.matchAll(/\r\n|[\r\n]/g), (match) => match.index! + match[0].length),
        ][line];
        if (start === undefined) return;
        const marker = /^(?:[ \t]*>[ \t]?)*[ \t]*(?:[-+*]|\d+[.)])[ \t]+\[[ xX]\]/.exec(
          text.slice(start),
        );
        if (marker) onToggleTask(start + marker[0].length - 2, box.checked);
      }}
    >
      <MarkdownPreviewArticle
        html={html}
        editable={!!onChange}
        articleRef={(article) => {
          if (!article) return;
          const editor = attachedEditor.current;
          let clearFind: (() => void) | undefined;
          if (findStart !== undefined && findEnd !== undefined) {
            const range = markdownSourceMap(article, text).range({
              start: findStart,
              end: findEnd,
            });
            const highlight = CSS.highlights.get('find-match') ?? new Highlight();
            CSS.highlights.set('find-match', highlight);
            highlight.add(range);
            clearFind = () => highlight.delete(range);
            if (editor.findReveal !== findReveal) {
              editor.findReveal = findReveal;
              const pane = article.parentElement!;
              const box = range.getBoundingClientRect();
              const view = pane.getBoundingClientRect();
              if (box.top < view.top || box.bottom > view.bottom)
                pane.scrollTop += box.top - view.top - view.height / 2;
            }
          }
          if (!onChange) return clearFind;
          const events = new AbortController();
          const options = { signal: events.signal };
          editor.source = text;
          let sourceMap: ReturnType<typeof markdownSourceMap> | undefined;
          const map = () => (sourceMap ??= markdownSourceMap(article, text));
          const domRange = () => {
            const selection = document.getSelection();
            if (!selection?.rangeCount) return;
            const range = selection.getRangeAt(0);
            if (article.contains(range.startContainer) && article.contains(range.endContainer))
              return range;
          };
          const updateSelection = () => {
            if (editor.composition || editor.pending || editor.selecting) return;
            const range = domRange();
            const selection = range && !range.collapsed && map().selection(range);
            onSelection?.(selection && range ? { ...selection, range } : null);
          };
          const readSelection = (range: AbstractRange) => {
            const caret = editor.caret;
            if (
              range.collapsed &&
              caret?.node === range.startContainer &&
              caret.offset === range.startOffset
            )
              return { start: caret.source, end: caret.source };
            return map().selection(range);
          };
          const restore = (selection: MarkdownSelection) => {
            if (!article.contains(document.activeElement)) article.focus({ preventScroll: true });
            map().position(selection);
            const range = domRange();
            editor.caret = range?.collapsed
              ? { node: range.startContainer, offset: range.startOffset, source: selection.start }
              : null;
            updateSelection();
          };
          const commit = (next: string, selection: MarkdownSelection, apply = onChange) => {
            if (next === text) {
              restore(selection);
              return;
            }
            editor.pending = { text: next, selection };
            apply(next);
          };
          const separator = /\r\n|[\r\n]/.exec(text)?.[0] === '\r\n' ? '\r\n' : '\n';
          const replace = (selection: MarkdownSelection, value: string, splitBlock = false) => {
            const insert = value.replace(/\r\n|[\r\n]/g, separator);
            const next = replaceMarkdownSelection(text, selection, insert, splitBlock);
            commit(next.text, next.selection);
          };
          if (editorRef) editorRef.current = { commit };
          const pending = editor.pending;
          if (pending?.text === text) {
            editor.pending = null;
            restore(pending.selection);
          }
          document.addEventListener('selectionchange', updateSelection, options);
          article.addEventListener(
            'pointerdown',
            () => {
              editor.caret = null;
              editor.selecting = true;
              onSelection?.(null);
            },
            options,
          );
          const endSelection = () => {
            if (!editor.selecting) return;
            editor.selecting = false;
            updateSelection();
          };
          document.addEventListener('pointerup', endSelection, options);
          document.addEventListener('pointercancel', endSelection, options);
          article.addEventListener(
            'keydown',
            (event) => {
              if (/^(Arrow|Home|End|Page)/.test(event.key)) editor.caret = null;
            },
            options,
          );
          article.addEventListener(
            'compositionstart',
            () => {
              const range = domRange();
              editor.composition = { selection: range && readSelection(range) };
            },
            options,
          );
          article.addEventListener(
            'compositionend',
            (event) => {
              const composition = editor.composition?.selection;
              editor.composition = null;
              article.innerHTML = html;
              sourceMap = undefined;
              if (composition) {
                if (event.data) replace(composition, event.data);
                else restore(composition);
              }
            },
            options,
          );
          article.addEventListener(
            'beforeinput',
            (event) => {
              if (editor.composition || event.isComposing) return;
              event.preventDefault();
              const range = event.getTargetRanges?.()[0] ?? domRange();
              if (!range) return;
              const selection = readSelection(range);
              if (!selection) return;
              const type = event.inputType;
              if (type === 'insertText' || type === 'insertReplacementText') {
                replace(selection, event.data ?? '');
              } else if (type === 'insertParagraph' || type === 'insertLineBreak') {
                const line = text.slice(
                  text.lastIndexOf('\n', selection.start - 1) + 1,
                  selection.start,
                );
                const list = /^([ \t]*(?:[-*+]|\d+[.)])[ \t]+)(?:\[[ xX]\][ \t]+)?/.exec(line);
                const fence = range.startContainer.parentElement?.closest('pre');
                replace(
                  selection,
                  type === 'insertLineBreak'
                    ? fence
                      ? '\n'
                      : '  \n'
                    : fence
                      ? '\n'
                      : list
                        ? `\n${list[1]}${list[0] !== list[1] ? '[ ] ' : ''}`
                        : '\n\n',
                  type === 'insertParagraph' && !fence,
                );
              } else if (type.startsWith('delete') && selection.start !== selection.end) {
                replace(selection, '');
              } else if (type === 'deleteContentBackward' || type === 'deleteContentForward') {
                const backward = type === 'deleteContentBackward';
                const node = range.startContainer;
                const offset = range.startOffset;
                if (node instanceof Text) {
                  const segments = new Intl.Segmenter().segment(node.data);
                  const adjacent = segments.containing(backward ? offset - 1 : offset);
                  if (adjacent) {
                    const character = document.createRange();
                    character.setStart(node, adjacent.index);
                    character.setEnd(node, adjacent.index + adjacent.segment.length);
                    const mapped = map().selection(character);
                    if (mapped) replace(mapped, '');
                    return;
                  }
                }
                const newline = backward
                  ? /(?:\r\n|\n)$/.exec(text.slice(0, selection.start))?.[0]
                  : /^(?:\r\n|\n)/.exec(text.slice(selection.end))?.[0];
                if (newline)
                  replace(
                    backward
                      ? { start: selection.start - newline.length, end: selection.end }
                      : { start: selection.start, end: selection.end + newline.length },
                    '',
                  );
              }
            },
            options,
          );
          const insertTransfer = (transfer: DataTransfer | null, range: Range | undefined) => {
            const selection = range && readSelection(range);
            if (!transfer || !selection) return;
            const images = [...transfer.files].filter((file) => file.type.startsWith('image/'));
            if (!onInsertImages || !images.length) {
              replace(selection, transfer.getData('text/plain'));
              return;
            }
            void onInsertImages(images).then((markup) => {
              if (markup && editor.source === text && article.isConnected)
                replace(selection, markup);
            });
          };
          article.addEventListener(
            'paste',
            (event) => {
              event.preventDefault();
              insertTransfer(event.clipboardData, domRange());
            },
            options,
          );
          article.addEventListener(
            'drop',
            (event) => {
              event.preventDefault();
              const point = document.caretPositionFromPoint(event.clientX, event.clientY);
              if (!point || !article.contains(point.offsetNode)) return;
              const range = document.createRange();
              range.setStart(point.offsetNode, point.offset);
              range.collapse(true);
              insertTransfer(event.dataTransfer, range);
            },
            options,
          );
          return () => {
            clearFind?.();
            events.abort();
            if (editorRef) editorRef.current = null;
          };
        }}
      />
    </div>
  );
}
