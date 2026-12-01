import type { ReactNode } from 'react';

export function Centered({ children, ...rest }: { children: ReactNode; role?: string }) {
  return (
    <div
      className="flex min-h-0 flex-1 items-center justify-center gap-1.5 p-6 text-center text-ui-body text-ink-2"
      {...rest}
    >
      {children}
    </div>
  );
}
