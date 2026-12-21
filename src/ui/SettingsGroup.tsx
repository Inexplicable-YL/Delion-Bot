import { QuestionMarkCircleIcon } from '@heroicons/react/24/outline';
import type { ReactNode } from 'react';
import { Card } from './Card';

export function SettingsGroup({
  action,
  children,
  description,
  settingId,
  title,
}: {
  action?: ReactNode;
  children: ReactNode;
  description?: string;
  settingId?: string;
  title?: ReactNode;
}) {
  return (
    <section className="grid min-w-0 gap-3" data-setting-id={settingId}>
      {(title || action) && (
        <SettingsGroupLabel action={action} description={description} title={title} />
      )}
      <Card
        className="min-w-0 overflow-hidden py-0 shadow-hairline in-data-settings:bg-inset in-data-wallpaper:wallpaper-panel"
        variant="surface"
      >
        {children}
      </Card>
    </section>
  );
}

export function SettingsGroupLabel({
  action,
  description,
  title,
}: {
  action?: ReactNode;
  description?: string;
  title?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2 in-data-settings:px-card-ui has-[[role=switch]]:flex-nowrap">
      <div className="flex min-w-0 items-center gap-1.5">
        <h2 className="text-ui-title-3 text-ink font-medium in-data-settings:text-ink">
          {title ?? ''}
        </h2>
        {description && (
          <span
            aria-label={description}
            className="shrink-0 text-ink-2"
            role="img"
            title={description}
          >
            <QuestionMarkCircleIcon className="size-4" />
          </span>
        )}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}
