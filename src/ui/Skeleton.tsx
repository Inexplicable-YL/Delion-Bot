import type * as React from 'react';
import { cn } from './cn';

function Skeleton({
  className,
  wave = false,
  ...props
}: React.ComponentProps<'div'> & { wave?: boolean }) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        'rounded-chip bg-fill',
        wave ? 'relative overflow-hidden' : 'animate-pulse motion-reduce:animate-none',
        className,
      )}
      data-slot="skeleton"
      {...props}
    >
      {wave && (
        <div className="absolute inset-0 animate-skeleton-wave bg-linear-to-r from-transparent via-surface to-transparent motion-reduce:hidden" />
      )}
    </div>
  );
}

export { Skeleton };
