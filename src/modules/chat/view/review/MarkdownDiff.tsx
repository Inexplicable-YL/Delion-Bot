import type { RefObject } from 'react';
import { MarkdownPreviewArticle } from '../../../document/view';
import { renderMarkdownDiff } from './markdown-diff';
import { synchronizeMarkdownScroll } from './markdown-scroll';
import './markdown-diff.css';

export function MarkdownDiff({
  before,
  after,
  patch,
  rendererRef,
}: {
  before: string | null;
  after: string | null;
  patch: string;
  rendererRef: RefObject<ReturnType<typeof synchronizeMarkdownScroll>>;
}) {
  const html = renderMarkdownDiff(before, after, patch);
  return (
    <div
      ref={(element) => {
        if (!element || !html.some(Boolean)) return;
        const renderer = synchronizeMarkdownScroll(element);
        rendererRef.current = renderer;
        return () => {
          renderer?.disconnect();
          rendererRef.current = null;
        };
      }}
      className="markdown-diff grid min-h-0 min-w-0 flex-1"
    >
      {(['更改前', '更改后'] as const).map((label, side) => (
        <section key={label} aria-label={label} className="flex min-h-0 min-w-0 flex-col">
          <div
            data-markdown-pane
            tabIndex={0}
            aria-label={label}
            className="min-h-0 flex-1 overflow-auto"
          >
            {(side === 0 ? before : after) === null ? (
              <p className="p-4 text-ui-body text-ink-2">此版本没有该文件</p>
            ) : (
              <MarkdownPreviewArticle html={html[side]!} />
            )}
          </div>
        </section>
      ))}
    </div>
  );
}
