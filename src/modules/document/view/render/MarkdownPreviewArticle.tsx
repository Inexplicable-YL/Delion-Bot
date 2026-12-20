import { t as i18nT } from '../../../../core/protocol/i18n';
import { useRef, type RefCallback } from 'react';
import { renderMermaid } from './mermaid';
import './markdown-preview.css';

export function MarkdownPreviewArticle({
  html,
  editable = false,
  articleRef,
}: {
  html: string;
  editable?: boolean;
  articleRef?: RefCallback<HTMLElement>;
}) {
  const rendered = useRef<{ article: HTMLElement; html: string } | null>(null);
  return (
    <article
      ref={(article) => {
        if (!article) return;
        if (rendered.current?.article !== article || rendered.current.html !== html) {
          article.innerHTML = html;
          rendered.current = { article, html };
        }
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
        return articleRef?.(article);
      }}
      className="markdown-preview"
      contentEditable={editable || undefined}
      spellCheck={editable ? false : undefined}
      role={editable ? 'textbox' : undefined}
      aria-label={i18nT('document.markdown_preview')}
      aria-multiline={editable || undefined}
      onClick={(event) => {
        if (editable && !event.ctrlKey && !event.metaKey) return;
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
    />
  );
}
