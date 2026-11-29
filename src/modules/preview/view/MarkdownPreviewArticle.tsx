import type { KeyboardEventHandler, MouseEventHandler, ReactNode } from 'react';
import { renderMermaid } from './mermaid';
import './markdown-preview.css';

export function MarkdownPreviewArticle({
  html,
  children,
  onDoubleClick,
  onKeyDown,
}: {
  html?: string;
  children?: ReactNode;
  onDoubleClick?: MouseEventHandler<HTMLElement>;
  onKeyDown?: KeyboardEventHandler<HTMLElement>;
}) {
  return (
    <article
      ref={(article) => {
        if (!article || (!html && !children)) return;
        for (const source of article.querySelectorAll<HTMLElement>(
          'pre .markdown-mermaid-source',
        )) {
          const code = source.textContent;
          void renderMermaid(`markdown-diagram-${crypto.randomUUID()}`, code).then(
            ({ svg }) => {
              if (!article.contains(source)) return;
              source.innerHTML = svg;
              source.className = 'markdown-mermaid-diagram';
            },
            () => {},
          );
        }
      }}
      className="markdown-preview"
      onDoubleClick={onDoubleClick}
      onKeyDown={onKeyDown}
      onClick={(event) => {
        if (!(event.target instanceof Element)) return;
        const href = event.target.closest('a')?.getAttribute('href');
        if (!href?.startsWith('#')) return;
        event.preventDefault();
        let id: string;
        try {
          id = decodeURIComponent(href.slice(1));
        } catch {
          return;
        }
        const article = event.currentTarget;
        const heading = article.querySelector(`#${CSS.escape(`user-content-${id}`)}`);
        const pane = article.parentElement;
        if (heading && pane) {
          pane.scrollTop += heading.getBoundingClientRect().top - pane.getBoundingClientRect().top;
        }
      }}
      dangerouslySetInnerHTML={html === undefined ? undefined : { __html: html }}
    >
      {html === undefined ? children : undefined}
    </article>
  );
}
