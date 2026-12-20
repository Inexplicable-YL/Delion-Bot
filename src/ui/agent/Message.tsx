'use client';

import { useState, type ComponentProps, type ReactNode } from 'react';
import {
  ArchiveBoxIcon as Archive,
  ArrowUpIcon as ArrowUp,
  ArrowUturnLeftIcon as RotateCcw,
  CheckIcon as Check,
  CubeIcon as Package,
  DocumentDuplicateIcon as Copy,
  ExclamationCircleIcon as CircleAlert,
  XMarkIcon as X,
} from '@heroicons/react/24/outline';
import { Button } from '../Button';
import { Card } from '../Card';
import { cn } from '../cn';
import { IconButton } from '../IconButton';
import { Shimmer } from '../Shimmer';
import { t } from '../i18n';

const COPY_FEEDBACK_MS = 1500;

export function UserMessage({ children }: { children: ReactNode }) {
  return <div className="group/message mb-5 flex flex-col items-end">{children}</div>;
}

export function UserBubble({ children }: { children: ReactNode }) {
  return (
    <div
      data-user-bubble
      className="max-w-message rounded-card bg-field px-3.5 py-2 text-ui-chat-body text-ink shadow-hairline wrap-anywhere"
    >
      {children}
    </div>
  );
}

export function MessageChips({ children }: { children: ReactNode }) {
  return <div className="mt-1.5 flex max-w-message flex-wrap justify-end gap-1.5">{children}</div>;
}

export function MessageChip({
  icon,
  title,
  onClick,
  children,
}: {
  icon?: ReactNode;
  title?: string;
  onClick?: () => void;
  children: ReactNode;
}) {
  const className =
    'flex h-7 min-w-0 max-w-full items-center gap-1.5 rounded-control bg-field px-2 text-ui-subhead text-ink-2 shadow-hairline';
  const content = (
    <>
      {icon}
      <span className="truncate">{children}</span>
    </>
  );

  return onClick ? (
    <button
      className={cn(className, 'transition-colors hover:bg-hover-strong hover:text-ink')}
      onClick={onClick}
      title={title}
      type="button"
    >
      {content}
    </button>
  ) : (
    <span className={className} title={title}>
      {content}
    </span>
  );
}

export function MessageComments({ comments }: { comments: { quote: string; comment?: string }[] }) {
  return (
    <div className="mb-1.5 grid max-w-message justify-items-end gap-1">
      {comments.map(({ quote, comment }, index) => (
        <div
          className="grid min-w-0 max-w-full gap-0.5 rounded-card bg-inset px-3 py-1.5 text-ui-subhead shadow-hairline wrap-anywhere"
          key={index}
        >
          <blockquote className="line-clamp-3 whitespace-pre-wrap border-l-2 border-line-strong pl-2 text-ink-2">
            {quote}
          </blockquote>
          {comment && <p className="whitespace-pre-wrap text-ink-2">{comment}</p>}
        </div>
      ))}
    </div>
  );
}

export function UserMessageEditor({
  editor,
  onSubmit,
  onCancel,
  submitDisabled,
  children,
}: {
  editor: ReactNode;
  onSubmit: () => void;
  onCancel: () => void;
  submitDisabled: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="mb-5 flex flex-col items-end">
      {editor}
      <div className="mt-1.5 flex items-center gap-1">
        <IconButton aria-label={t('ui.cancel_editing')} onClick={onCancel} title={t('ui.cancel')}>
          <X />
        </IconButton>
        <Button
          aria-label={t('ui.resend')}
          className="rounded-full"
          disabled={submitDisabled}
          onClick={onSubmit}
          size="icon-xs"
          title={t('ui.resend')}
        >
          <ArrowUp />
        </Button>
      </div>
      {children}
    </div>
  );
}

export function AssistantMessage({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      className={cn('group/message mb-8 min-w-0 text-ui-body wrap-anywhere', className)}
      {...props}
    />
  );
}

export function MessageActions({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        'mt-0.5 flex items-center gap-0.5 opacity-0 transition-opacity group-focus-within/message:opacity-100 group-hover/message:opacity-100',
        className,
      )}
    >
      {children}
    </div>
  );
}

export function CopyAction({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <IconButton
      aria-label={label}
      onClick={() => {
        void navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), COPY_FEEDBACK_MS);
      }}
      title={t('ui.copy')}
    >
      {copied ? <Check className="text-success" /> : <Copy />}
    </IconButton>
  );
}

export function ErrorCard({ reason, onRetry }: { reason: string; onRetry?: () => void }) {
  return (
    <div
      role="alert"
      className="my-3 flex items-start gap-2 rounded-card bg-danger-tint px-3 py-2 text-ui-body text-ink"
    >
      <CircleAlert aria-hidden className="mt-1 size-4 shrink-0 text-danger" />
      <p className="min-w-0 flex-1 break-words">{reason}</p>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="-my-0.5 flex h-7 shrink-0 items-center gap-1 rounded-control px-2 text-ui-subhead text-ink-2 transition-colors hover:bg-surface hover:text-ink"
        >
          <RotateCcw aria-hidden className="size-4" />
          {t('ui.retry')}
        </button>
      )}
    </div>
  );
}

export function ExtensionMessage({
  customType,
  children,
}: {
  customType: string;
  children: ReactNode;
}) {
  return (
    <Card className="my-3 grid gap-1.5" variant="inset">
      <span className="flex items-center gap-1.5 text-ui-subhead text-ink-2">
        <Package aria-hidden className="size-4" />
        {t('ui.extension', { customType })}
      </span>
      {children}
    </Card>
  );
}

export function CompactionDivider({
  pending = false,
  mode,
  releasedTokens,
  children,
}: {
  pending?: boolean;
  mode?: 'manual' | 'auto';
  releasedTokens?: number;
  children?: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const released =
    releasedTokens === undefined
      ? undefined
      : releasedTokens >= 1000
        ? `${Number((releasedTokens / 1000).toFixed(1))}k`
        : String(releasedTokens);
  const label = [
    t('ui.context_compacted'),
    mode && (mode === 'manual' ? t('ui.manual') : t('ui.auto')),
    released !== undefined && t('ui.tokens_released', { tokens: released }),
  ]
    .filter(Boolean)
    .join(' · ');
  const divider = (
    <>
      <span className="h-px flex-1 bg-line" />
      <Archive aria-hidden className="size-4 shrink-0" />
      {pending ? (
        <Shimmer>{t('ui.compacting_context')}</Shimmer>
      ) : (
        <span className="text-center">{label}</span>
      )}
      <span className="h-px flex-1 bg-line" />
    </>
  );

  const dividerClass = 'flex items-center gap-3 text-ui-body text-ink-2';
  return children && !pending ? (
    <details className="my-6" onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary
        className={cn(
          dividerClass,
          'cursor-pointer list-none rounded-control hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-ink',
        )}
        data-trace-toggle=""
      >
        {divider}
      </summary>
      {expanded && <div className="mt-3 rounded-card bg-inset p-4">{children}</div>}
    </details>
  ) : (
    <div className={cn('my-6', dividerClass)} role="status">
      {divider}
    </div>
  );
}
