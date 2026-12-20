import {
  intlDateTimeFormat,
  intlRelativeTimeFormat,
  t as i18nT,
} from '../../../../core/protocol/i18n';
import { useId, useState, type ComponentProps, type ReactNode } from 'react';
import { cn } from '../../../../ui/cn';
import { CollapseChevron } from '../../../../ui/Collapse';
import { Button } from '../../../../ui/Button';
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '../../../../ui/Dialog';
import { Input } from '../../../../ui/Input';
import { Resizer } from '../../../../ui/Resizer';

const MIN_FILES_HEIGHT = 96;
const MIN_TIMELINE_HEIGHT = 28;
const dateOptions: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' };
const timelineOptions: Intl.DateTimeFormatOptions = {
  dateStyle: 'medium',
  timeStyle: 'medium',
};

export const timelineTimeFormat = {
  format(value: Date | number) {
    return intlDateTimeFormat(timelineOptions).format(value);
  },
};

export function relativeTime(at: number, now: number): string {
  const seconds = Math.floor(Math.max(0, now - at) / 1000);
  if (seconds < 5) return i18nT('review.now');
  const relative = (unit: Intl.RelativeTimeFormatUnit, value: number) =>
    intlRelativeTimeFormat({ numeric: 'auto', style: 'short' }).format(value, unit);
  if (seconds < 60) return relative('second', -seconds);
  if (seconds < 3600) return relative('minute', -Math.floor(seconds / 60));
  if (seconds < 86_400) return relative('hour', -Math.floor(seconds / 3600));
  if (seconds < 604_800) return relative('day', -Math.floor(seconds / 86_400));
  return intlDateTimeFormat(dateOptions).format(at);
}

export function TimelineSection({
  open,
  onToggle,
  onLoadMore,
  title,
  subtitle,
  actions,
  message,
  children,
}: {
  open: boolean;
  onToggle: () => void;
  onLoadMore?: () => void;
  title: string;
  subtitle: string | null;
  actions: ReactNode;
  message: string | null;
  children: ReactNode;
}) {
  const [listHeight, setListHeight] = useState<number | null>(null);
  const [sizes, setSizes] = useState({ available: 0, chrome: 0, content: 0 });
  const listId = useId();
  const observeSize = (section: HTMLElement | null) => {
    const parent = section?.parentElement;
    const content = section?.querySelector<HTMLElement>('[data-slot="file-timeline-content"]');
    if (!section || !parent || !content) return;
    const update = () => {
      const height = content.offsetHeight;
      const layout = {
        available: parent.clientHeight,
        chrome: section.offsetHeight - height,
        content: height,
      };
      setSizes((current) =>
        current.available === layout.available &&
        current.chrome === layout.chrome &&
        current.content === layout.content
          ? current
          : layout,
      );
    };
    const observer = new ResizeObserver(update);
    observer.observe(parent);
    observer.observe(section);
    observer.observe(content);
    update();
    return () => observer.disconnect();
  };
  const reservedHeight = Math.min(MIN_FILES_HEIGHT, sizes.available / 2);
  const maxHeight = Math.max(0, sizes.available - reservedHeight - sizes.chrome);
  const minHeight = Math.min(MIN_TIMELINE_HEIGHT, maxHeight);

  return (
    <section
      aria-label={title}
      className="@container flex shrink-0 flex-col"
      ref={observeSize}
      style={sizes.available ? { maxHeight: sizes.chrome + maxHeight } : undefined}
    >
      {open && maxHeight > minHeight ? (
        <Resizer
          className="z-raised h-px shrink-0 bg-line"
          label={i18nT('review.adjust_height', { value0: title })}
          max={maxHeight}
          min={minHeight}
          onChange={setListHeight}
          orientation="horizontal"
          reverse
          value={Math.max(minHeight, Math.min(maxHeight, sizes.content))}
        />
      ) : (
        <div aria-hidden="true" className="h-px shrink-0 bg-line" />
      )}
      <div className="flex shrink-0 items-center gap-1 px-2 py-1">
        <h2 className="min-w-0 flex-1">
          <button
            aria-controls={listId}
            aria-expanded={open}
            className="flex min-h-control-xs w-full items-center gap-1 rounded-control px-1 text-left touch:min-h-control-lg"
            onClick={onToggle}
            type="button"
          >
            <CollapseChevron className="text-ink-2" open={open} />
            <span className="flex min-w-0 items-baseline gap-1 whitespace-nowrap">
              <span className="shrink-0 text-ui-callout text-ink">{title}</span>
              {subtitle && (
                <span className="min-w-0 truncate text-ui-caption text-ink-2" title={subtitle}>
                  {subtitle}
                </span>
              )}
            </span>
          </button>
        </h2>
        {open && actions}
      </div>
      <div
        className={cn('min-h-0 overflow-y-auto pb-1', listHeight === null && 'max-h-56')}
        data-slot="file-timeline-content"
        hidden={!open}
        id={listId}
        style={open && listHeight !== null ? { height: listHeight } : undefined}
      >
        {message && (
          <p className="px-3 py-1 text-ui-subhead text-ink-2" role="status">
            {message}
          </p>
        )}
        {open && children}
        {open && onLoadMore && (
          <div
            aria-hidden
            className="h-px"
            ref={(node) => {
              if (!node) return;
              const observer = new IntersectionObserver(
                ([entry]) => {
                  if (!entry?.isIntersecting) return;
                  observer.disconnect();
                  onLoadMore();
                },
                { root: node.parentElement, rootMargin: '0px 0px 100px' },
              );
              observer.observe(node);
              return () => observer.disconnect();
            }}
          />
        )}
      </div>
    </section>
  );
}

export function TimelineRow({
  current,
  highlighted,
  marker,
  name,
  caption,
  at,
  time,
  className,
  ...props
}: ComponentProps<'button'> & {
  current: boolean;
  highlighted?: boolean;
  marker: 'local' | 'git';
  name: string;
  caption?: string;
  at: string;
  time: string | null;
}) {
  return (
    <button
      {...props}
      aria-current={current || undefined}
      className={cn(
        'flex min-h-control-xs w-full items-center gap-1.5 rounded-control py-1 pr-3 pl-4 text-left text-ui-callout text-ink hover:bg-hover touch:min-h-control-lg',
        (current || highlighted) && 'bg-selected hover:bg-selected',
        className,
      )}
      type="button"
    >
      {marker === 'git' ? (
        <svg
          aria-hidden
          className="h-4 w-2.5 shrink-0 text-ink-2"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          viewBox="0 0 10 16"
        >
          <path d="M5 0v4M5 12v4" />
          <circle cx="5" cy="8" r="3.5" />
        </svg>
      ) : (
        <span aria-hidden className="size-2.5 shrink-0 rounded-full border-2 border-ink-2" />
      )}
      <span className="min-w-0 flex-1 truncate">
        {name}
        {caption && <span className="ml-1.5 text-ui-caption text-ink-2">{caption}</span>}
      </span>
      {time ? (
        <time
          className="shrink-0 text-ui-subhead whitespace-nowrap tabular-nums text-ink-2"
          dateTime={at}
          title={timelineTimeFormat.format(Date.parse(at))}
        >
          {time}
        </time>
      ) : (
        <span aria-hidden className="relative -my-1 w-6 shrink-0 self-stretch">
          <span className="absolute inset-y-0 left-1/2 w-px bg-line" />
        </span>
      )}
    </button>
  );
}

export function TimelineRenameDialog({
  open,
  draft,
  busy,
  onDraftChange,
  onCancel,
  onSubmit,
}: {
  open: boolean;
  draft: string;
  busy: boolean;
  onDraftChange: (draft: string) => void;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onCancel();
      }}
    >
      <DialogContent size="sm" aria-describedby={undefined}>
        <DialogTitle>{i18nT('review.rename_record')}</DialogTitle>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (draft.trim()) onSubmit();
          }}
        >
          <Input
            aria-label={i18nT('review.record_name')}
            autoFocus
            className="my-4"
            maxLength={120}
            onChange={(event) => onDraftChange(event.target.value)}
            value={draft}
          />
          <DialogFooter className="mt-0">
            <Button disabled={busy} onClick={onCancel} variant="ghost">
              {i18nT('review.cancel')}
            </Button>
            <Button disabled={busy || !draft.trim()} type="submit">
              {i18nT('review.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
