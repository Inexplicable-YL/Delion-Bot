'use client';

import type { ComponentProps, ReactNode } from 'react';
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

const MENU_HEADING_UNITS = 6;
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
  size = 'icon-lg',
  onSend,
  onStop,
}: {
  contextUsage?: { usage: ContextIndicatorUsage; cacheHitRate: string };
  stoppable: boolean;
  sendable: boolean;
  sendTitle: string;
  size?: 'icon' | 'icon-lg';
  onSend: () => void;
  onStop: () => void;
}) {
  const label = stoppable ? '停止执行' : '发送';
  const Icon = stoppable ? Square : ArrowUp;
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
      <Icon />
      {ring}
    </Button>
  );
  return contextUsage ? (
    <ContextIndicator
      {...contextUsage}
      disabled={disabled}
      disabledReason={disabled && title !== label ? title : undefined}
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
  side = 'top',
  children,
  ...props
}: ComponentProps<'ul'> & {
  activeIndex: number;
  itemCount: number;
  groupStarts?: number[];
  onClose: () => void;
  side?: 'top' | 'bottom';
}) {
  const headingOffset =
    groupStarts.filter((start) => start <= activeIndex).length * MENU_HEADING_UNITS;
  const hasGroups = groupStarts.length > 0;
  return (
    <Popover open onOpenChange={(open) => !open && onClose()}>
      <PopoverAnchor aria-hidden="true" className="pointer-events-none absolute inset-0" />
      <PopoverContent
        align="start"
        asChild
        className="relative max-h-[min(calc(var(--spacing)*64),var(--radix-popover-content-available-height))] w-(--radix-popover-trigger-width) min-w-0 animate-none bg-surface! shadow-raised! backdrop-blur-none [--prompt-menu-row-height:var(--spacing-row-compact)] touch:[--prompt-menu-row-height:var(--spacing-control-lg)]"
        collisionPadding={12}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onInteractOutside={(event) => event.preventDefault()}
        onOpenAutoFocus={(event) => event.preventDefault()}
        side={side}
        sideOffset={8}
        style={
          hasGroups
            ? { scrollPaddingTop: `calc(var(--spacing) * ${MENU_HEADING_UNITS})` }
            : undefined
        }
      >
        <ul role="listbox" {...props}>
          <span
            aria-hidden
            className="pointer-events-none absolute inset-x-1 h-(--prompt-menu-row-height) rounded-chip bg-hover"
            style={{
              top: `calc(var(--prompt-menu-row-height) * ${activeIndex} + var(--spacing) * ${headingOffset + 1})`,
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

export function PromptInputMenuGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <li role="group" aria-label={label}>
      <div
        aria-hidden
        className="sticky top-0 z-sticky -mx-1 bg-surface [container-type:scroll-state]"
        style={{ height: `calc(var(--spacing) * ${MENU_HEADING_UNITS})` }}
      >
        <div className="flex h-full items-center px-3 text-ui-callout text-ink-2">
          {label}
          <span className="pointer-events-none absolute inset-x-0 -top-1 h-1 bg-surface opacity-0 [@container_scroll-state(stuck:_top)]:opacity-100" />
          <span className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-line opacity-0 [@container_scroll-state(stuck:_top)]:opacity-100" />
        </div>
      </div>
      <ul role="presentation">{children}</ul>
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
          aria-label="关闭提示"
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
