'use client';

import { useState, type ComponentProps, type ReactNode } from 'react';
import {
  ArrowUpIcon as ArrowUp,
  CheckIcon as Check,
  Cog6ToothIcon as Settings,
  ExclamationCircleIcon as CircleAlert,
  StopIcon as Square,
  XMarkIcon as X,
} from '@heroicons/react/24/outline';
import { Button } from '../Button';
import { cn } from '../cn';
import { Popover, PopoverAnchor, PopoverContent } from '../Popover';
import { ContextIndicator, type ContextIndicatorUsage } from './ContextIndicator';
import { t } from '../i18n';

const MENU_HEADING_UNITS = 6;
const MENU_OFFSET = 8;
const MENU_EDGE_PADDING = 12;
const scrollRowIntoView = (node: HTMLLIElement | null) =>
  node?.scrollIntoView({ block: 'nearest' });

export function PromptInput({
  dragging = false,
  dropHint,
  material = 'solid',
  className,
  children,
  ...props
}: ComponentProps<'div'> & {
  dragging?: boolean;
  dropHint: string;
  material?: 'solid' | 'glass' | 'embedded';
}) {
  const radius = material === 'glass' ? 'rounded-window' : 'rounded-card';
  return (
    <div
      className={cn(
        '@container relative',
        radius,
        material === 'glass'
          ? 'glass outline-line-strong focus-within:outline-1'
          : material === 'solid' &&
              cn(
                'border border-line bg-surface shadow-card transition-colors duration-base focus-within:border-line-strong',
                dragging && 'border-transparent',
              ),
        className,
      )}
      {...props}
    >
      {dragging && (
        <div
          className={cn(
            'pointer-events-none absolute inset-0 z-raised grid place-items-center border-2 border-dashed border-line-strong bg-page/80 text-ui-body text-ink-2',
            radius,
          )}
        >
          {dropHint}
        </div>
      )}
      {children}
    </div>
  );
}

export function PromptInputAttachments({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return <div className={cn('grid gap-1.5', className ?? 'px-3 pt-3')}>{children}</div>;
}

export function PromptInputToolbar({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      data-slot="prompt-input-toolbar"
      className={cn(
        'flex items-center gap-1',
        className ?? 'px-2.5 pb-2.5 pt-1 @max-[160px]:gap-0.5 @max-[160px]:px-1.5',
      )}
    >
      {children}
    </div>
  );
}

export function PromptInputTrigger({ className, ...props }: ComponentProps<'button'>) {
  return (
    <button
      className={cn(
        'flex h-7 min-w-0 shrink items-center gap-1 rounded-control px-1.5 text-ui-subhead text-ink-2 transition-colors duration-base hover:bg-hover hover:text-ink',
        className,
      )}
      type="button"
      {...props}
    />
  );
}

export function PromptInputSubmit({
  contextUsage,
  stoppable,
  sendable,
  sendTitle,
  sendLabel = t('ui.send'),
  sendIcon,
  size = 'icon-lg',
  onSend,
  onStop,
}: {
  contextUsage?: { usage: ContextIndicatorUsage; cacheHitRate: string };
  stoppable: boolean;
  sendable: boolean;
  sendTitle: string;
  sendLabel?: string;
  sendIcon?: ReactNode;
  size?: 'icon' | 'icon-lg';
  onSend: () => void;
  onStop: () => void;
}) {
  const label = stoppable ? t('ui.stop_3') : sendLabel;
  const disabled = !stoppable && !sendable;
  const title = stoppable ? label : sendTitle;
  const renderButton = (ring?: ReactNode) => (
    <Button
      aria-label={label}
      className={ring ? 'relative' : undefined}
      disabled={disabled}
      onClick={stoppable ? onStop : onSend}
      title={ring ? undefined : title}
      size={size}
      variant={stoppable ? 'default' : sendable ? 'accent' : 'secondary'}
    >
      {stoppable ? <Square /> : (sendIcon ?? <ArrowUp />)}
      {ring}
    </Button>
  );

  return contextUsage ? (
    <ContextIndicator
      {...contextUsage}
      actionTitle={sendIcon && !stoppable ? title : undefined}
      disabled={disabled}
      renderButton={renderButton}
    />
  ) : (
    renderButton()
  );
}

export function PromptInputMenu({
  activeIndex,
  itemCount,
  groupStarts = [],
  onClose,
  children,
  ...props
}: ComponentProps<'ul'> & {
  activeIndex: number;
  itemCount: number;
  groupStarts?: number[];
  onClose: () => void;
}) {
  const [placement, setPlacement] = useState<{
    side: 'top' | 'bottom';
    height: number;
    anchorTop: number;
  } | null>(null);
  const [measureAnchor] = useState(() => (anchor: HTMLSpanElement | null) => {
    const prompt = anchor?.parentElement;
    if (!prompt) return;
    const boundary = prompt.closest('[data-prompt-menu-boundary]');
    const scope = prompt.closest('[data-prompt-menu-scope]');
    const header = scope?.querySelector(':scope > [data-prompt-menu-header]');
    const measure = () => {
      const rootStyle = getComputedStyle(document.documentElement);
      const rowToken = window.matchMedia?.('(pointer: coarse)').matches
        ? '--spacing-control-lg'
        : '--spacing-row-compact';
      const minHeight =
        ((MENU_HEADING_UNITS + 2) * parseFloat(rootStyle.getPropertyValue('--spacing')) +
          parseFloat(rootStyle.getPropertyValue(rowToken))) *
        parseFloat(rootStyle.fontSize);
      const { top, bottom } = prompt.getBoundingClientRect();
      const bounds = boundary?.getBoundingClientRect();
      const boundaryTop = Math.max(0, bounds?.top ?? 0);
      const headerBox = header?.getBoundingClientRect();
      const safeTop = Math.max(boundaryTop, headerBox?.bottom ?? 0) + MENU_EDGE_PADDING;
      const above = top - safeTop - MENU_OFFSET;
      const viewportBottom = document.documentElement.clientHeight;
      const below =
        Math.min(viewportBottom, bounds?.bottom ?? viewportBottom) -
        bottom -
        MENU_EDGE_PADDING -
        MENU_OFFSET;
      const abovePanel =
        headerBox && header?.getAttribute('data-prompt-menu-header') === 'floating'
          ? headerBox.top - boundaryTop - MENU_EDGE_PADDING - MENU_OFFSET
          : 0;
      const anchorTop =
        above < minHeight && abovePanel >= minHeight && headerBox ? headerBox.top - top : 0;
      const spaceAbove = anchorTop ? abovePanel : above;
      const side = spaceAbove >= minHeight || spaceAbove >= below ? 'top' : 'bottom';
      const height = Math.max(0, side === 'top' ? spaceAbove : below);
      setPlacement((current) =>
        current?.side === side && current.height === height && current.anchorTop === anchorTop
          ? current
          : { side, height, anchorTop },
      );
    };
    const observer = new ResizeObserver(measure);
    for (const element of [prompt, prompt.parentElement, boundary, scope, header])
      if (element) observer.observe(element);
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    measure();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  });
  const headingOffset =
    groupStarts.filter((start) => start <= activeIndex).length * MENU_HEADING_UNITS;
  const hasGroups = groupStarts.length > 0;
  const activeTop = `calc(var(--prompt-menu-row-height) * ${activeIndex} + var(--spacing) * ${headingOffset + 1})`;
  return (
    <Popover open onOpenChange={(open) => !open && onClose()}>
      <PopoverAnchor asChild>
        <span
          aria-hidden
          className="pointer-events-none absolute inset-0"
          ref={measureAnchor}
          style={{ top: placement?.anchorTop }}
        />
      </PopoverAnchor>
      <PopoverContent
        align="start"
        asChild
        className="relative max-h-[min(calc(var(--spacing)*64),var(--radix-popover-content-available-height))] w-(--radix-popover-trigger-width) min-w-0 animate-none not-in-data-wallpaper:bg-surface! shadow-raised! backdrop-blur-none [--prompt-menu-row-height:var(--spacing-row-compact)] touch:[--prompt-menu-row-height:var(--spacing-control-lg)]"
        collisionPadding={MENU_EDGE_PADDING}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onInteractOutside={(event) => event.preventDefault()}
        onOpenAutoFocus={(event) => event.preventDefault()}
        side={placement?.side ?? 'top'}
        sideOffset={MENU_OFFSET}
        style={{
          ...(hasGroups && {
            scrollPaddingTop: `calc(var(--spacing) * ${MENU_HEADING_UNITS + 1})`,
          }),
          ...(placement && {
            maxHeight: `min(calc(var(--spacing) * 64), var(--radix-popover-content-available-height), ${placement.height}px)`,
          }),
        }}
      >
        <ul
          role="listbox"
          onScroll={({ currentTarget }) => {
            currentTarget.style.setProperty('--prompt-menu-scroll', `${currentTarget.scrollTop}px`);
          }}
          {...props}
        >
          <span
            aria-hidden
            className="pointer-events-none absolute inset-x-1 h-(--prompt-menu-row-height) rounded-chip bg-hover"
            style={{
              top: activeTop,
              clipPath: hasGroups
                ? `inset(max(0px, var(--prompt-menu-scroll, 0px) + var(--spacing) * ${MENU_HEADING_UNITS + 1} - ${activeTop}) 0 0)`
                : undefined,
              opacity: activeIndex < itemCount ? 1 : 0,
              transition:
                'top 220ms cubic-bezier(0.23,1,0.32,1), height 220ms cubic-bezier(0.23,1,0.32,1), opacity 150ms ease',
            }}
          />
          {children}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

export function PromptInputMenuGroup({
  label,
  start,
  groupIndex,
  children,
}: {
  label: string;
  start: number;
  groupIndex: number;
  children: ReactNode;
}) {
  return (
    <li role="group" aria-label={label}>
      <div
        aria-hidden
        className="sticky top-0 z-sticky flex items-center px-2 text-ui-callout text-ink-2"
        style={{ height: `calc(var(--spacing) * ${MENU_HEADING_UNITS})` }}
      >
        {label}
      </div>
      <ul
        role="presentation"
        style={{
          clipPath: `inset(max(0px, var(--prompt-menu-scroll, 0px) - var(--prompt-menu-row-height) * ${start} - var(--spacing) * ${groupIndex * MENU_HEADING_UNITS}) 0 0)`,
        }}
      >
        {children}
      </ul>
    </li>
  );
}

export function PromptInputMenuItem({
  id,
  selected,
  icon,
  title,
  onHover,
  onSelect,
  children,
}: {
  id: string;
  selected: boolean;
  icon: ReactNode;
  title?: string;
  onHover: () => void;
  onSelect: () => void;
  children: ReactNode;
}) {
  return (
    <li
      aria-selected={selected}
      className="relative z-10 flex h-(--prompt-menu-row-height) w-full items-center gap-2.5 rounded-chip px-2 text-left"
      id={id}
      onClick={onSelect}
      onMouseDown={(event) => event.preventDefault()}
      onMouseEnter={onHover}
      ref={selected ? scrollRowIntoView : undefined}
      role="option"
      title={title}
    >
      {icon}
      {children}
    </li>
  );
}

export function PromptInputNotice({
  inline = false,
  message,
  onDismiss,
}: {
  inline?: boolean;
  message: string;
  onDismiss?: () => void;
}) {
  return (
    <div
      className={cn(
        'flex items-start gap-2 rounded-card bg-surface px-3 py-1.5 text-ui-body text-ink shadow-hairline',
        inline ? 'mb-2' : 'absolute inset-x-0 bottom-full z-10 mb-2',
      )}
      role="alert"
    >
      <CircleAlert aria-hidden className="mt-1 size-4 shrink-0 text-danger" />
      <p className="min-w-0 flex-1 break-words">{message}</p>
      {onDismiss && (
        <button
          aria-label={t('ui.dismiss_notice')}
          className="-mr-1 flex size-6 shrink-0 items-center justify-center rounded-chip text-ink-2 transition-colors hover:bg-surface hover:text-ink"
          onClick={onDismiss}
          type="button"
        >
          <X className="size-4" />
        </button>
      )}
    </div>
  );
}

export function PromptInputOption({
  active,
  className,
  ...props
}: ComponentProps<'button'> & { active: boolean }) {
  return (
    <button
      className={cn(
        'flex h-7.5 w-full items-center gap-1 rounded-chip px-2 text-left text-ui-body transition-colors',
        active ? 'bg-hover font-medium text-ink' : 'text-ink-2 hover:bg-hover hover:text-ink',
        className,
      )}
      type="button"
      {...props}
    />
  );
}

export function PromptInputOptionCheck() {
  return <Check className="ms-auto size-4 shrink-0 text-ink" />;
}

export function PromptInputSetup({
  message,
  actionLabel,
  onAction,
}: {
  message: string;
  actionLabel: string;
  onAction: () => void;
}) {
  return (
    <div className="grid gap-2 px-1.5 py-2">
      <p className="text-ui-subhead text-ink-2">{message}</p>
      <Button
        className="w-full justify-start [&_svg]:size-3.5"
        onClick={onAction}
        size="sm"
        variant="outline"
      >
        <Settings />
        {actionLabel}
      </Button>
    </div>
  );
}
