import type { ComponentProps } from 'react';
import { cn } from './cn';

export function ToggleChip({
  pressed,
  className,
  children,
  ...props
}: ComponentProps<'button'> & { pressed: boolean }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      className={cn(
        'rounded-control border border-line px-2 py-1 text-ui-subhead transition-colors',
        pressed ? 'border-transparent bg-selected text-ink' : 'text-ink-2 hover:bg-hover-strong',
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}
