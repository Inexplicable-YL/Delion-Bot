import { QuestionMarkCircleIcon } from '@heroicons/react/24/outline';
import { useState, type ReactNode } from 'react';
import { CollapsibleSection } from '../../../ui/Collapse';

export function HelpDetails({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <CollapsibleSection
      open={open}
      onOpenChange={setOpen}
      title={
        <span className="flex min-h-control-xs items-center text-ui-button text-ink-2">
          {title}
        </span>
      }
    >
      {children}
    </CollapsibleSection>
  );
}

export function HelpHint({ text }: { text: string }) {
  return (
    <span
      aria-label={text}
      className="inline-flex cursor-default align-middle text-ink-2"
      role="img"
      title={text}
    >
      <QuestionMarkCircleIcon className="size-4" />
    </span>
  );
}
