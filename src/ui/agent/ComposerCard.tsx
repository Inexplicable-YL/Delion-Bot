'use client';

import type { ReactNode } from 'react';
import { XMarkIcon } from '@heroicons/react/24/outline';
import { cn } from '../cn';
import { IconButton } from '../IconButton';

export const composerCardFrame =
  'block size-full overflow-hidden rounded-card border border-line bg-inset';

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
        className="absolute -top-2 -right-2 rounded-pill hover:bg-transparent pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100 touch:pointer-events-auto touch:opacity-100 [&_svg]:size-3"
        onClick={onRemove}
        onMouseDown={(event) => event.preventDefault()}
        size="xs"
      >
        <span className="grid size-badge place-items-center rounded-pill bg-ink text-page">
          <XMarkIcon />
        </span>
      </IconButton>
    </div>
  );
}

export const composerCardLayout = cn(
  composerCardFrame,
  'flex flex-col gap-2 p-2.5 text-left text-ui-subhead',
);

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
      <div className="min-h-0 w-full flex-1">
        <p className="line-clamp-4 whitespace-pre-wrap break-words text-ink-2">{children}</p>
      </div>
      <div className="flex w-full min-w-0 items-center gap-1.5 text-ink [&_svg]:size-4 [&_svg]:shrink-0">
        {icon}
        <span className="truncate">{label}</span>
      </div>
    </>
  );
}
