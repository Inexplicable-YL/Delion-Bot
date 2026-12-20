import { t as i18nT } from '../../../../core/protocol/i18n';
import type { ComponentProps, RefObject } from 'react';
import { ArrowRightIcon } from '@heroicons/react/24/outline';
import { Button } from '../../../../ui/Button';
import {
  MarkdownPreview,
  MarkdownPreviewArticle,
  type MarkdownPreviewEditor,
} from '../../../document/view';
import { renderMarkdownDiff } from './markdown-diff';
import { synchronizeMarkdownScroll } from './markdown-scroll';
import './markdown-diff.css';

export function MarkdownDiff({
  before,
  after,
  patch,
  rendererRef,
  edit,
  onRequestChange,
}: {
  before: string | null;
  after: string | null;
  patch: string;
  rendererRef: RefObject<ReturnType<typeof synchronizeMarkdownScroll>>;
  edit?: {
    entryId: string;
    resolveImage?: (src: string) => string;
    onChange: (text: string) => void;
    editorRef: RefObject<MarkdownPreviewEditor | null>;
  };
  onRequestChange?: ComponentProps<typeof MarkdownPreview>['onRequestChange'];
}) {
  const requestSide = after === null ? 0 : 1;
  const { html, ranges } = renderMarkdownDiff(before, after, patch, {
    mapSourceSide: edit ? 1 : onRequestChange ? requestSide : undefined,
    editable: !!edit,
    resolveImage: edit?.resolveImage,
  });
  const positions =
    edit &&
    [before ?? '', after ?? ''].map((source) => [
      0,
      ...Array.from(source.matchAll(/\n/g), (match) => match.index + 1),
      source.length,
    ]);
  return (
    <div
      ref={(element) => {
        if (!element) return;
        const renderer = synchronizeMarkdownScroll(element);
        rendererRef.current = renderer;
        return () => {
          renderer?.disconnect();
          rendererRef.current = null;
        };
      }}
      className="markdown-diff relative grid min-h-0 min-w-0 flex-1"
    >
      {([i18nT('review.before_change'), i18nT('review.after_change')] as const).map(
        (label, side) => {
          const text = side === 0 ? before : after;
          const editor = side === 1 ? edit : undefined;
          const request = side === requestSide ? onRequestChange : undefined;
          return (
            <section key={label} aria-label={label} className="flex min-h-0 min-w-0 flex-col">
              {text !== null && (editor || request) ? (
                <MarkdownPreview
                  text={text}
                  rendered={html[side]!}
                  entryId={editor?.entryId}
                  onChange={editor?.onChange}
                  editorRef={editor?.editorRef}
                  onRequestChange={request}
                  paneProps={{ 'data-markdown-pane': '', tabIndex: 0, 'aria-label': label }}
                />
              ) : (
                <div
                  data-markdown-pane
                  tabIndex={0}
                  aria-label={label}
                  className="min-h-0 flex-1 overflow-auto"
                >
                  {text === null ? (
                    <p className="p-4 text-ui-body text-ink-2">
                      {i18nT('review.this_file_does_not')}
                    </p>
                  ) : (
                    <MarkdownPreviewArticle html={html[side]!} />
                  )}
                </div>
              )}
            </section>
          );
        },
      )}
      {edit && positions && after !== null && (
        <div className="markdown-diff-reverts pointer-events-none absolute inset-y-0 z-sticky w-0">
          {Array.from(ranges, ([group, range]) => (
            <Button
              key={group}
              variant="secondary"
              size="icon-xs"
              className="pointer-events-auto absolute -translate-x-1/2 bg-surface"
              aria-label={i18nT('review.undo_block')}
              title={i18nT('review.undo_block')}
              data-markdown-revert={group}
              data-markdown-line={range.after[0]}
              onClick={() => {
                const [original, modified] = positions;
                const previous = (before ?? '').slice(
                  original![range.before[0]],
                  original![range.before[1]],
                );
                const from = modified![range.after[0]] ?? after.length;
                const next =
                  after.slice(0, from) +
                  previous +
                  after.slice(modified![range.after[1]] ?? after.length);
                const editor = edit.editorRef.current;
                if (editor) editor.commit(next, { start: from, end: from });
                else edit.onChange(next);
              }}
            >
              <ArrowRightIcon />
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}
