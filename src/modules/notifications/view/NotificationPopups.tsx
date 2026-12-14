import { BellIcon } from '@heroicons/react/24/outline';
import { useState } from 'react';
import type { Navigate } from '../../../app/module';
import { subscribe } from '../../../core/protocol/contract';
import { Button } from '../../../ui/Button';
import { ToastCard } from '../../../ui/Toast';
import { notificationsContract } from '../contract';
import {
  notificationsClient,
  notifyFailure,
  openNotification,
  useNotificationState,
} from './use-notifications';

export function NotificationPopups({
  activeSessionId,
  activeTaskId,
  inCenter,
  navigate,
  readSession,
}: {
  readSession: (id: string) => Promise<void>;
  activeSessionId: string | null;
  activeTaskId: string | undefined;
  inCenter: boolean;
  navigate: Navigate;
}) {
  const { data } = useNotificationState();
  const [ids, setIds] = useState<string[]>([]);
  const dismiss = (id: string) => setIds((current) => current.filter((value) => value !== id));
  return (
    <section
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-app-inset z-toast flex flex-col items-end gap-2 px-app pb-3 max-md:bottom-toast-mobile max-md:items-center"
      ref={() => {
        const readCurrent = () => {
          if (!document.hasFocus() || document.hidden) return;
          if (activeSessionId && !inCenter) void readSession(activeSessionId).catch(notifyFailure);
        };
        readCurrent();
        const clear = () => setIds([]);
        window.addEventListener('focus', readCurrent);
        window.addEventListener('blur', clear);
        const unsubscribe = subscribe(
          notificationsContract,
          window.delionBot?.bridge,
          'arrived',
          ({ id, target, muted }) => {
            if (!document.hasFocus() || document.hidden || inCenter) return;
            if (
              !('url' in target) &&
              ((target.page === 'chat' &&
                activeSessionId &&
                target.sessionId === activeSessionId) ||
                (target.page === 'schedule' && activeTaskId && target.taskId === activeTaskId))
            ) {
              void notificationsClient.markRead(id).catch(notifyFailure);
            } else if (!muted) setIds((current) => [...current.slice(-2), id]);
          },
        );
        return () => {
          unsubscribe();
          window.removeEventListener('focus', readCurrent);
          window.removeEventListener('blur', clear);
        };
      }}
    >
      {!inCenter &&
        !data?.snoozedUntil &&
        data?.items
          .filter(
            ({ id, readAt, target }) =>
              ids.includes(id) &&
              !readAt &&
              ('url' in target ||
                !(target.page === 'chat' && target.sessionId === activeSessionId)),
          )
          .map((item) => (
            <ToastCard
              key={item.id}
              variant="neutral"
              icon={BellIcon}
              title={item.title}
              className="animate-toast-in items-center motion-reduce:animate-none"
              onClose={() => dismiss(item.id)}
              action={
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => openNotification(item, navigate)}
                >
                  查看
                </Button>
              }
            >
              <p className="mt-0.5 truncate text-ui-subhead text-ink-2">{item.body}</p>
            </ToastCard>
          ))}
    </section>
  );
}
