import type { ReactNode } from 'react';
import { cn } from './cn';

export function ToggleChip({
  pressed,
  onClick,
  className,
  children,
}: {
  pressed: boolean;
  onClick: () => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      className={cn(
        'rounded-control border border-line px-2 py-1 text-ui-subhead transition-colors',
        pressed ? 'border-transparent bg-selected text-ink' : 'text-ink-2 hover:bg-hover-strong',
        className,
      )}
      onClick={onClick}
    >
      {children}
    </button>
  );
}
