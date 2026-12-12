import type { ComponentProps, ReactNode } from 'react';
import { cn } from '../cn';

export const inlineTokenText =
  'text-ui-body font-semibold text-accent-ink touch:text-ui-input-touch';

export function InlineTokenIcon({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      data-slot="inline-token-icon"
      className={cn(
        'me-0.5 inline-flex size-5 shrink-0 items-center justify-center align-baseline before:w-0 before:whitespace-nowrap before:opacity-0 before:content-["x"] [&>*]:size-4',
        className,
      )}
    >
      {children}
    </span>
  );
}

export function InlineToken({
  icon,
  children,
  className,
  ...props
}: ComponentProps<'span'> & { icon: ReactNode }) {
  return (
    <span
      className={cn(
        inlineTokenText,
        'inline-flex max-w-full items-center align-baseline whitespace-nowrap',
        className,
      )}
      {...props}
    >
      <InlineTokenIcon>{icon}</InlineTokenIcon>
      <span className="min-w-0 self-baseline truncate">{children}</span>
    </span>
  );
}
