'use client';

import { memo, useState, type ReactNode } from 'react';
import { CheckIcon as Check, DocumentDuplicateIcon as Copy } from '@heroicons/react/24/outline';

export type ToolCardProps = {
  icon: ReactNode;
  title: string;
  stats?: { added: number; deleted: number };
  copyText?: string;
  failed?: boolean;
  bodyClassName?: string;
  children: ReactNode;
};

export function ToolCard({
  icon,
  title,
  stats,
  copyText,
  failed = false,
  bodyClassName,
  children,
}: ToolCardProps) {
  const [copied, setCopied] = useState(false);

  const copy = () => {
    void navigator.clipboard
      .writeText(copyText ?? '')
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      })
      .catch((error: unknown) => console.error('Copy failed', error));
  };

  return (
    <div className="relative w-full overflow-hidden rounded-card bg-surface shadow-card">
      {failed && (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-y-0 left-0 z-10 w-error-indicator bg-danger"
        />
      )}

      <div className="flex min-h-11 items-center gap-2 border-b border-line px-4 py-2 text-ui-chat-body">
        {icon}
        <span className="min-w-0 truncate font-mono leading-normal text-ink">{title}</span>
        {stats && (
          <span className="ml-auto inline-flex shrink-0 items-center gap-2 font-mono text-ui-chat-body tabular-nums">
            <span className="text-success">+{stats.added}</span>
            <span className="text-danger">-{stats.deleted}</span>
          </span>
        )}
        {copyText !== undefined && (
          <button
            type="button"
            aria-label="Copy code"
            onClick={copy}
            className={`-mr-1 ml-auto flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-chip px-1.5 text-ui-chat-body
              font-medium transition-colors duration-fast hover:bg-hover
              ${copied ? 'text-success' : 'text-ink-2 hover:text-ink'}`}
          >
            {copied ? (
              <Check aria-hidden className="size-4" />
            ) : (
              <Copy aria-hidden className="size-4" />
            )}
            {copied ? 'Copied' : 'Copy'}
          </button>
        )}
      </div>
      <div className={bodyClassName}>{children}</div>
    </div>
  );
}

export const PlainLines = memo(function PlainLines({ lines }: { lines: string[] }) {
  return (
    <div className="py-3 font-mono text-ui-chat-body text-ink-2">
      <div className="relative">
        <span className="pointer-events-none absolute inset-y-0 left-5 w-px bg-line" />
        {lines.map((line, i) => (
          <div key={i} className="grid grid-cols-[1.25rem_minmax(0,1fr)] items-start">
            <span className="select-none text-center text-ui-chat-body text-ink-2">{i + 1}</span>
            <code className="pr-3 pl-1 break-words whitespace-pre-wrap">{line}</code>
          </div>
        ))}
      </div>
    </div>
  );
});
