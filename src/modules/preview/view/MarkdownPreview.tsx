import { useState, type ReactNode } from 'react';
import { Button } from '../../../ui/Button';
import { MarkdownPreviewArticle } from './MarkdownPreviewArticle';
import { renderMarkdownPreview } from './markdown-preview';

export type MarkdownSourceBlock = { start: number; end: number };

export function MarkdownPreview({
  text,
  resolveImage,
  initialScroll,
  onScroll,
  onEditBlock,
  onToggleTask,
  editingBlock,
  editor,
}: {
  text: string;
  resolveImage: (src: string) => string;
  initialScroll: () => number;
  onScroll: (top: number) => void;
  onEditBlock?: (block: MarkdownSourceBlock) => void;
  onToggleTask?: (marker: number, checked: boolean) => void;
  editingBlock?: MarkdownSourceBlock;
  editor?: ReactNode;
}) {
  const pane = document.createElement('div');
  pane.append(
    renderMarkdownPreview(text, {
      resolveImage,
      editableTasks: !!onToggleTask && !editingBlock,
      ...(onEditBlock && {
        attributes: ['data-markdown-edit-start'],
        decorate: (tokens) => {
          for (const token of tokens) {
            if (token.level !== 0 || token.nesting < 0 || !token.map || token.type === 'inline')
              continue;
            const attr = ` data-markdown-edit-start="${token.map[0]}"`;
            if (token.type === 'html_block') {
              token.content = token.content.replace(/^(\s*<[a-z][\w-]*)(?=[\s/>])/i, `$1${attr}`);
            } else {
              token.attrSet('data-markdown-edit-start', String(token.map[0]));
            }
          }
        },
      }),
    }),
  );
  let before = '';
  let after = '';
  let replaced = false;
  const starts = [
    0,
    ...Array.from(text.matchAll(/\r\n|\n|\r/g), (match) => match.index! + match[0].length),
  ];
  if (onEditBlock) {
    const blocks: { element: HTMLElement; start: number }[] = [];
    for (const element of pane.querySelectorAll<HTMLElement>(':scope > *')) {
      const startLine =
        element.getAttribute('data-markdown-edit-start') ??
        (element.matches('pre') &&
          element.firstElementChild?.getAttribute('data-markdown-edit-start'));
      if (typeof startLine !== 'string') continue;
      const start = starts[Number(startLine)];
      if (start !== undefined) blocks.push({ element, start });
    }
    for (const [index, { element, start }] of blocks.entries()) {
      const limit = blocks[index + 1]?.start ?? text.length;
      const end = start + text.slice(start, limit).replace(/[\r\n]+$/, '').length;
      element.tabIndex = 0;
      if (!element.title) element.title = '双击编辑';
      element.dataset.markdownEditStart = String(start);
      element.dataset.markdownEditEnd = String(end);
    }
    const active =
      editingBlock && blocks.find(({ start }) => start === editingBlock.start)?.element;
    if (active) {
      const head = document.createElement('div');
      const tail = document.createElement('div');
      for (const node of Array.from(pane.childNodes)) {
        if (node === active) {
          replaced = true;
          continue;
        }
        (replaced ? tail : head).append(node);
      }
      before = head.innerHTML;
      after = tail.innerHTML;
    }
  }
  const activate = (target: EventTarget) => {
    if (!onEditBlock || editingBlock || !(target instanceof Element)) return;
    if (target.closest('a[href], summary, input')) return;
    const block = target.closest<HTMLElement>('[data-markdown-edit-end]');
    if (block)
      onEditBlock({
        start: Number(block.dataset.markdownEditStart),
        end: Number(block.dataset.markdownEditEnd),
      });
  };
  const [restoreScroll] = useState(() => (element: HTMLDivElement | null) => {
    if (element) element.scrollTop = initialScroll();
  });
  return (
    <div
      ref={restoreScroll}
      tabIndex={0}
      aria-label="Markdown 预览"
      className="min-h-0 flex-1 overflow-auto"
      onScroll={(event) => onScroll(event.currentTarget.scrollTop)}
      onClick={(event) => {
        const box = event.target;
        if (!onToggleTask || editingBlock || !(box instanceof HTMLInputElement)) return;
        if (box.dataset.markdownTaskLine === undefined) return;
        const line = Number(box.dataset.markdownTaskLine);
        const start = starts[line];
        if (start === undefined) return;
        const marker = /^(?:[ \t]*>[ \t]?)*[ \t]*(?:[-+*]|\d+[.)])[ \t]+\[[ xX]\]/.exec(
          text.slice(start, starts[line + 1]),
        );
        if (marker) onToggleTask(start + marker[0].length - 2, box.checked);
      }}
    >
      <MarkdownPreviewArticle
        html={replaced ? undefined : pane.innerHTML}
        onDoubleClick={(event) => activate(event.target)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') activate(event.target);
        }}
      >
        {replaced && (
          <>
            <div className="contents" dangerouslySetInnerHTML={{ __html: before }} />
            {editor}
            <div className="contents" dangerouslySetInnerHTML={{ __html: after }} />
          </>
        )}
      </MarkdownPreviewArticle>
      {onEditBlock &&
        !pane.childElementCount &&
        !replaced &&
        (editingBlock ? (
          editor
        ) : (
          <Button
            className="mx-auto block"
            variant="ghost"
            onClick={() => onEditBlock({ start: 0, end: text.length })}
          >
            编辑正文
          </Button>
        ))}
    </div>
  );
}
