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
  description?: ReactNode;
  settingId?: string;
  title?: ReactNode;
}) {
  return (
    <section className="grid min-w-0 gap-3" data-setting-id={settingId}>
      {(title || action) && (
        <SettingsGroupLabel action={action} description={description} title={title} />
      )}
      <Card
        className="min-w-0 overflow-hidden py-0 shadow-hairline in-data-wallpaper:wallpaper-panel"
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
  description?: ReactNode;
  title?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2 has-[[role=switch]]:flex-nowrap">
      <div className="grid min-w-0 gap-1">
        <h2 className="text-ui-title-3 text-ink">{title ?? ''}</h2>
        {description && <p className="text-ui-callout text-ink-2">{description}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}
