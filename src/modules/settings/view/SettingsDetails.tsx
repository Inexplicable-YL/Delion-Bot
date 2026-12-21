import { ChevronRightIcon } from '@heroicons/react/24/outline';
import type { ReactNode } from 'react';

export function SettingsDetails({
  title,
  children,
  settingId,
}: {
  title: string;
  children: ReactNode;
  settingId?: string;
}) {
  return (
    <details data-setting-id={settingId} className="group/details min-w-0">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 py-3.5 text-ui-body text-ink focus-visible:shadow-focus">
        {title}
        <ChevronRightIcon className="size-4 shrink-0 text-ink-2 transition-transform duration-fast group-open/details:rotate-90" />
      </summary>
      <div className="border-t border-line">{children}</div>
    </details>
  );
}
