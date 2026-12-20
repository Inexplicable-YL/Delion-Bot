import { t as i18nT } from '../../../core/protocol/i18n';
import { BellIcon } from '@heroicons/react/24/outline';
import { useState } from 'react';
import type { Navigate, NoticeKind } from '../../../app/module';
import { subscribe } from '../../../core/protocol/contract';
import { Button } from '../../../ui/Button';
import { ToastCard } from '../../../ui/Toast';
import { notificationsContract, type NotificationItem, type NotificationTarget } from '../contract';
import {
  notificationsClient,
  notifyFailure,
  openNotification,
  useNotificationState,
} from './use-notifications';

const MAX_POPUPS = 3;
export const POPUP_DISMISS_MS = 8000;

function Popup({
  item,
  kind,
  onClose,
  onOpen,
}: {
  item: NotificationItem;
  kind: NoticeKind | undefined;
  onClose: () => void;
  onOpen: () => void;
}) {
  return (
    <div
      className="pointer-events-auto max-w-full"
      ref={(node) => {
        if (!node || kind?.actionable) return;
        const timer = setTimeout(onClose, POPUP_DISMISS_MS);
        return () => clearTimeout(timer);
      }}
    >
      <ToastCard
        variant="neutral"
        icon={kind?.icon ?? BellIcon}
        title={i18nT(item.titleKey)}
        className="animate-toast-in items-center motion-reduce:animate-none"
        onClose={onClose}
        action={
          <Button size="sm" variant="secondary" onClick={onOpen}>
            {kind?.actionable
              ? i18nT('notifications.go_to_processing')
              : i18nT('notifications.view')}
          </Button>
        }
      >
        <p className="mt-0.5 truncate text-ui-subhead text-ink-2">{item.body}</p>
      </ToastCard>
    </div>
  );
}

export function NotificationPopups({
  activeSessionId,
  activeTaskId,
  inCenter,
  kinds,
  navigate,
  readSession,
}: {
  readSession: (id: string) => Promise<void>;
  activeSessionId: string | null;
  activeTaskId: string | undefined;
  inCenter: boolean;
  kinds: Record<string, NoticeKind>;
  navigate: Navigate;
}) {
  const { data } = useNotificationState();
  const [ids, setIds] = useState<string[]>([]);
  const dismiss = (id: string) => setIds((current) => current.filter((value) => value !== id));
  const isActive = (target: NotificationTarget) =>
    !('url' in target) &&
    ((target.page === 'chat' && activeSessionId !== null && target.sessionId === activeSessionId) ||
      (target.page === 'schedule' && activeTaskId !== undefined && target.taskId === activeTaskId));
  const focused = () => document.hasFocus() && !document.hidden;
  return (
    <section
      aria-label={i18nT('notifications.notification_reminder')}
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-app-inset z-toast flex flex-col items-end gap-2 px-app pb-3 max-md:bottom-toast-mobile max-md:items-center"
      ref={() => {
        const readCurrent = () => {
          if (focused() && activeSessionId && !inCenter)
            void readSession(activeSessionId).catch(notifyFailure);
        };
        readCurrent();
        window.addEventListener('focus', readCurrent);
        const unsubscribe = subscribe(
          notificationsContract,
          window.nisyro?.bridge,
          'arrived',
          ({ id, source, target, muted }) => {
            if (inCenter) return;
            if (isActive(target)) {
              if (focused()) void notificationsClient.markRead(id).catch(notifyFailure);
              return;
            }
            if (!muted || kinds[source]?.actionable)
              setIds((current) => [...current.slice(1 - MAX_POPUPS), id]);
          },
        );
        return () => {
          unsubscribe();
          window.removeEventListener('focus', readCurrent);
        };
      }}
    >
      {!inCenter &&
        data?.items
          .filter(
            (item) =>
              ids.includes(item.id) &&
              !item.readAt &&
              !isActive(item.target) &&
              (!data.snoozedUntil || kinds[item.source]?.actionable),
          )
          .map((item) => (
            <Popup
              item={item}
              key={item.id}
              kind={kinds[item.source]}
              onClose={() => dismiss(item.id)}
              onOpen={() => openNotification(item, navigate)}
            />
          ))}
    </section>
  );
}
