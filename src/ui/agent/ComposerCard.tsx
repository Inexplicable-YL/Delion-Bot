'use client';

import type { ReactNode } from 'react';
import { XMarkIcon } from '@heroicons/react/24/outline';
import { cn } from '../cn';
import { IconButton } from '../IconButton';

export const composerCardFrame =
  'block size-full overflow-hidden rounded-card border border-line bg-surface';

export function ComposerCard({
  removeLabel,
  onRemove,
  children,
}: {
  removeLabel: string;
  onRemove: () => void;
  children: ReactNode;
}) {
  return (
    <div className="group relative size-28 shrink-0 select-none">
      {children}
      <IconButton
        aria-label={removeLabel}
        className="absolute -top-1.5 -right-2 translate-x-px -translate-y-px rounded-pill transition-opacity duration-fast hover:bg-transparent pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100 touch:pointer-events-auto touch:opacity-100 [&_svg]:size-3"
        onClick={onRemove}
        onMouseDown={(event) => event.preventDefault()}
        size="xs"
      >
        <span className="grid size-4.5 place-items-center rounded-pill border border-surface bg-ink text-page">
          <XMarkIcon />
        </span>
      </IconButton>
    </div>
  );
}

export const composerCardLayout = cn(
  composerCardFrame,
  'flex flex-col gap-2 p-2.5 text-left text-ui-subhead transition-colors duration-fast group-hover:bg-hover',
);

export const composerCardText =
  'line-clamp-4 whitespace-pre-wrap break-words text-ui-caption text-ink-2';

export function ComposerCardBody({
  icon,
  label,
  children,
}: {
  icon: ReactNode;
  label: string;
  children: ReactNode;
}) {
  return (
    <>
      <div className="min-h-0 w-full flex-1">{children}</div>
      <div className="flex w-full min-w-0 items-center gap-1.5 text-ui-subhead text-ink [&_svg]:size-3.5 [&_svg]:shrink-0">
        {icon}
        <span className="truncate">{label}</span>
      </div>
    </>
  );
}
