import { ClockIcon } from '@heroicons/react/24/outline';
import { useQuery } from '@tanstack/react-query';
import { intlDateTimeFormat, t } from '../../../../core/protocol/i18n';
import { Callout } from '../../../../ui/Alert';
import { EmptyState } from '../../../../ui/EmptyState';
import { Spinner } from '../../../../ui/Spinner';
import type { PermissionActivity } from '../../contract';
import { chatClient } from '../client';

export function PermissionActivityList({ sessionId }: { sessionId: string }) {
  const activity = useQuery({
    queryKey: ['chat', 'permission-activity', sessionId],
    queryFn: () => chatClient.permissionActivity(sessionId),
    enabled: Boolean(window.nisyro),
  });
  if (activity.isError)
    return (
      <Callout className="mt-2" role="alert">
        {t('chat.failed_to_load_authorization')}
      </Callout>
    );
  if (activity.isPending)
    return (
      <div
        role="status"
        className="grid place-items-center py-5 text-ink-2"
        aria-label={t('chat.loading_authorization')}
      >
        <Spinner />
      </div>
    );
  if (!activity.data.length)
    return <EmptyState className="p-4" icon={ClockIcon} title={t('chat.permission_no_checks')} />;
  const labels: Record<PermissionActivity['source'], string> = {
    model: t('chat.permission_reviewed'),
    grant: t('chat.permission_remembered'),
    approved: t('chat.permission_approved'),
    denied: t('chat.permission_declined'),
    blocked: t('chat.permission_blocked'),
    cancelled: t('chat.permission_interrupted'),
    unavailable: t('chat.permission_unavailable'),
    sandbox: t('chat.permission_confined'),
    changed: t('chat.permission_mode_changed'),
  };
  const formatter = intlDateTimeFormat({
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  return (
    <>
      <p className="mt-2 text-ui-caption text-ink-2">{t('chat.permission_recent_description')}</p>
      <ol className="mt-2 grid min-h-0 gap-1 overflow-y-auto overscroll-contain">
        {activity.data.map(({ id, tool, at, source }) => (
          <li
            key={id}
            className="flex min-w-0 items-center gap-2 rounded-control bg-inset px-3 py-1.5"
          >
            <div className="min-w-0 flex-1">
              <p className="font-mono text-ui-callout wrap-anywhere text-ink" dir="auto">
                {tool}
              </p>
              <time
                dateTime={new Date(at).toISOString()}
                className="text-ui-caption text-ink-2 tabular-nums"
              >
                {formatter.format(at)}
              </time>
            </div>
            <span className="shrink-0 text-ui-callout text-ink-2">{labels[source]}</span>
          </li>
        ))}
      </ol>
    </>
  );
}
