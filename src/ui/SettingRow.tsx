import type { ReactNode } from 'react';
import { cn } from './cn';

export function SettingRow({
  children,
  description,
  inline,
  leading,
  nested,
  settingId,
  title,
}: {
  children: ReactNode;
  description?: ReactNode;
  inline?: boolean;
  leading?: ReactNode;
  nested?: boolean;
  settingId: string;
  title: ReactNode;
}) {
  const label = (
    <div className="grid min-w-0 grid-cols-1 content-start gap-1">
      <h3 className="text-ui-body text-ink">{title}</h3>
      {description && <p className="text-ui-callout text-ink-2">{description}</p>}
    </div>
  );
  return (
    <div
      className={cn(
        'min-h-row-regular border-b border-line py-3.5 last:border-0',
        nested && 'ml-4',
      )}
      data-setting-id={settingId}
    >
      <div className={cn('flex items-center gap-x-4 gap-y-3', !inline && 'flex-wrap')}>
        {leading ? (
          <div className="flex w-44 min-w-0 grow items-center gap-3">
            {leading}
            {label}
          </div>
        ) : (
          <div className={inline ? 'shrink-0' : 'w-44 grow'}>{label}</div>
        )}
        <div
          className={cn(
            'ml-auto grid min-w-0 max-w-full content-start justify-items-end gap-2',
            inline && 'min-w-0 flex-1',
          )}
        >
          {children}
        </div>
      </div>
    </div>
  );
}
