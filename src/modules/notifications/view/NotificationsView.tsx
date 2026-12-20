import { getLocale, intlDateTimeFormat, t as i18nT } from '../../../core/protocol/i18n';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Fragment, useState } from 'react';
import {
  AdjustmentsHorizontalIcon as SlidersHorizontal,
  ArrowTopRightOnSquareIcon as Open,
  ArrowsUpDownIcon as ArrowsUpDown,
  BellIcon as Bell,
  BellSlashIcon as BellOff,
  CheckIcon as Check,
  ClipboardDocumentCheckIcon as CheckCheck,
  DocumentDuplicateIcon as Copy,
} from '@heroicons/react/24/outline';
import type { Navigate, NoticeKind } from '../../../app/module';
import { errorMessage } from '../../../core/protocol/contract';
import { Callout } from '../../../ui/Alert';
import { Button } from '../../../ui/Button';
import { cn } from '../../../ui/cn';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '../../../ui/ContextMenu';
import { CountBadge } from '../../../ui/CountBadge';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../../../ui/DropdownMenu';
import { EmptyState } from '../../../ui/EmptyState';
import { StatusPill } from '../../../ui/StatusPill';
import type { NotificationItem } from '../contract';
import { useNotificationSourceFilter } from './source-filter';
import {
  notificationsClient,
  notifyFailure,
  openNotification,
  useNotificationState,
} from './use-notifications';

type Kinds = Record<string, NoticeKind>;

const sortLabels = {
  unread: 'notifications.unread_first',
  source: 'notifications.by_source',
  newest: 'notifications.latest_first',
};
type NotificationSort = keyof typeof sortLabels;

function formatTime(value: string, now: number): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const minutes = Math.round((date.getTime() - now) / 60_000);
  if (minutes > -1) return i18nT('notifications.just_now');
  if (minutes > -60) return i18nT('notifications.minutes_ago', { value0: Math.abs(minutes) });
  const hours = Math.round(minutes / 60);
  if (hours > -24) return i18nT('notifications.hours_ago', { value0: Math.abs(hours) });
  const days = Math.round(hours / 24);
  if (days > -7) return i18nT('notifications.days_ago', { value0: Math.abs(days) });
  return intlDateTimeFormat({ month: 'long', day: 'numeric' }).format(date);
}

function snoozeUntil(kind: '30m' | '1h' | 'tomorrow'): string {
  const until = new Date();
  if (kind === '30m') until.setMinutes(until.getMinutes() + 30);
  else if (kind === '1h') until.setHours(until.getHours() + 1);
  else {
    until.setDate(until.getDate() + 1);
    until.setHours(9, 0, 0, 0);
  }
  return until.toISOString();
}

function SourceIcon({ kind }: { kind: NoticeKind | undefined }) {
  const Icon = kind?.icon ?? Bell;
  return <Icon aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-ink-2" />;
}

function NotificationRow({
  item,
  kinds,
  now,
  loading,
  onOpen,
  onMarkRead,
}: {
  item: NotificationItem;
  kinds: Kinds;
  now: number;
  loading: boolean;
  onOpen: () => void;
  onMarkRead: () => void;
}) {
  const title = i18nT(item.titleKey);
  const unread = !item.readAt;
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <article className="group relative rounded-card transition-colors duration-base hover:bg-hover data-[state=open]:bg-hover">
          <button
            className={cn(
              'flex w-full items-start gap-3 rounded-card px-3 py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
              unread && 'pr-14',
            )}
            onClick={onOpen}
            type="button"
          >
            <SourceIcon kind={kinds[item.source]} />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2">
                <span className="min-w-0 break-words text-ui-body font-normal">{title}</span>
                {unread ? (
                  <StatusPill className="shrink-0" size="sm" tone="accent">
                    {i18nT('notifications.unread')}
                  </StatusPill>
                ) : null}
              </span>
              <span className="mt-1 block break-words text-ui-body text-ink-2 line-clamp-3">
                {item.body}
              </span>
              <span className="mt-2 block text-ui-subhead tabular-nums text-ink-2">
                {i18nT(kinds[item.source]?.label ?? item.source)} ·{' '}
                {formatTime(item.createdAt, now)}
              </span>
            </span>
          </button>
          {unread ? (
            <Button
              aria-label={i18nT('notifications.mark_as_read', {
                value0: title,
              })}
              className="absolute top-1/2 right-2.5 -translate-y-1/2 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 touch:opacity-100"
              disabled={loading}
              onClick={onMarkRead}
              size="icon-sm"
              title={i18nT('notifications.mark_as_read_2')}
              variant="ghost"
            >
              <Check className="size-4" />
            </Button>
          ) : null}
        </article>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={onOpen}>
          <Open />
          {i18nT('notifications.open_notification')}
        </ContextMenuItem>
        {unread ? (
          <ContextMenuItem disabled={loading} onSelect={onMarkRead}>
            <Check />
            {i18nT('notifications.mark_as_read_2')}
          </ContextMenuItem>
        ) : null}
        <ContextMenuSeparator />
        <ContextMenuItem
          onSelect={() => {
            const text = [title, item.body].filter(Boolean).join('\n');
            void navigator.clipboard.writeText(text).catch(notifyFailure);
          }}
        >
          <Copy />
          {i18nT('notifications.copy_content')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

export function notificationsPage(kinds: Kinds) {
  return function NotificationsPage({ navigate }: { navigate: Navigate }) {
    return <NotificationsView kinds={kinds} navigate={navigate} />;
  };
}

function NotificationsView({ navigate, kinds }: { navigate: Navigate; kinds: Kinds }) {
  const [sort, setSort] = useState<NotificationSort>('unread');
  const sortTitle = i18nT('notifications.sort_by', { value0: i18nT(sortLabels[sort]) });
  const all = Object.keys(kinds);
  const hidden = useNotificationSourceFilter((store) => store.hidden);
  const toggleSource = useNotificationSourceFilter((store) => store.toggleSource);
  const sources = all.filter((source) => !hidden.includes(source));
  const filtered = sources.length < all.length;
  const allState = useNotificationState();
  const filteredState = useQuery({
    queryKey: ['notifications', 'state', sources],
    queryFn: () => notificationsClient.state(sources),
    enabled: filtered,
  });
  const query = filtered ? filteredState : allState;
  const state = query.data;
  const now = allState.dataUpdatedAt;
  const action = useMutation({
    mutationFn: (run: () => Promise<unknown>) => run(),
    onError: notifyFailure,
  });
  const loading = action.isPending;
  const markRead = (id: string) => action.mutate(() => notificationsClient.markRead(id));
  const snooze = (until: string | null) =>
    action.mutate(() => notificationsClient.setSnooze(until));
  const label = (source: string) => i18nT(kinds[source]?.label ?? source);
  const compareGroups = (a: NotificationItem, b: NotificationItem) => {
    if (sort === 'unread') return Number(!!a.readAt) - Number(!!b.readAt);
    if (sort === 'source') return label(a.source).localeCompare(label(b.source), getLocale());
    return 0;
  };
  const items = (state?.items ?? [])
    .filter((item) => sources.includes(item.source))
    .sort((a, b) => compareGroups(a, b) || Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const sourceErrors = state
    ? Object.entries(state.refresh).flatMap(([source, value]) =>
        value.error ? [`${label(source)}：${value.error}`] : [],
      )
    : [];

  return (
    <div className="mx-auto flex h-full w-full max-w-reading flex-col overflow-y-auto p-app">
      <header className="flex items-center justify-between gap-3 border-b pb-4 max-md:items-start max-md:flex-col">
        <div className="flex items-center gap-2">
          <h1 className="text-ui-large-title">{i18nT('notifications.notifications')}</h1>
          {state?.unreadCount ? (
            <span
              className="inline-flex"
              title={i18nT('notifications.unread_items', { value0: state.unreadCount })}
            >
              <CountBadge
                className="bg-accent-fill font-medium text-on-accent"
                count={state.unreadCount}
              />
              <span className="sr-only">{i18nT('notifications.unread_items_2')}</span>
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <Button
            aria-label={i18nT('notifications.mark_all_as_read')}
            disabled={loading || !state?.unreadCount}
            onClick={() =>
              action.mutate(() => notificationsClient.markAllRead(filtered ? sources : undefined))
            }
            size="sm"
            title={i18nT('notifications.mark_all_as_read')}
            variant="ghost"
          >
            <CheckCheck className="size-4" />
            {i18nT('notifications.all_read')}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                aria-label={i18nT('notifications.filter_sources')}
                size="icon-sm"
                title={i18nT('notifications.filter_sources')}
                variant="ghost"
              >
                <SlidersHorizontal className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {all.map((source) => (
                <DropdownMenuCheckboxItem
                  checked={!hidden.includes(source)}
                  key={source}
                  onCheckedChange={() => toggleSource(source, all)}
                  onSelect={(event) => event.preventDefault()}
                >
                  {label(source)}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button aria-label={sortTitle} size="icon-sm" title={sortTitle} variant="ghost">
                <ArrowsUpDown className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuRadioGroup
                value={sort}
                onValueChange={(value) => setSort(value as NotificationSort)}
              >
                {Object.entries(sortLabels).map(([value, name]) => (
                  <DropdownMenuRadioItem key={value} value={value}>
                    {i18nT(name)}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                aria-label={i18nT('notifications.pause_notifications')}
                disabled={loading}
                size="icon-sm"
                title={i18nT('notifications.pause_notifications')}
                variant="ghost"
              >
                <BellOff className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => snooze(snoozeUntil('30m'))}>
                {i18nT('notifications.30_minutes')}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => snooze(snoozeUntil('1h'))}>
                {i18nT('notifications.1_hour')}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => snooze(snoozeUntil('tomorrow'))}>
                {i18nT('notifications.tomorrow_at_9am')}
              </DropdownMenuItem>
              {state?.snoozedUntil ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => snooze(null)}>
                    {i18nT('notifications.resume_notification')}
                  </DropdownMenuItem>
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      {state?.snoozedUntil ? (
        <div className="mt-4 flex items-start gap-2 rounded-card border border-line bg-inset px-4 py-3 text-ui-body text-ink-2">
          <BellOff aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <p>
            {i18nT('notifications.has_been_suspended_to')}
            {new Date(state.snoozedUntil).toLocaleString(getLocale())}
            {i18nT('notifications.new_notifications_will_still')}
          </p>
        </div>
      ) : null}

      {query.error ? (
        <Callout
          action={
            <Button
              className="mt-2"
              onClick={() => void query.refetch()}
              size="sm"
              variant="outline"
            >
              {i18nT('notifications.retry')}
            </Button>
          }
          className="mt-4"
          role="alert"
        >
          {errorMessage(query.error)}
        </Callout>
      ) : null}
      {sourceErrors.map((message) => (
        <Callout className="mt-3" key={message} role="status">
          {message}
        </Callout>
      ))}

      {query.isPending && !query.error ? (
        <p className="py-12 text-center text-ui-body text-ink-2">
          {i18nT('notifications.getting_notifications')}
        </p>
      ) : null}
      {state && items.length === 0 ? (
        <EmptyState
          className="py-12"
          title={
            filtered
              ? i18nT('notifications.there_is_no_notification', {
                  value0: sources.map(label).join('、'),
                })
              : i18nT('notifications.no_notification_yet')
          }
        />
      ) : null}

      <section
        aria-label={i18nT('notifications.notification_list')}
        className="mt-4 flex flex-col gap-1 pb-6"
      >
        {state && state.totalCount > state.items.length && (
          <p className="text-ui-subhead text-ink-2">
            {i18nT('notifications.show_recent')}
            {state.items.length} {i18nT('notifications.articles_total')} {state.totalCount}
            {i18nT('notifications.notification')}
          </p>
        )}
        {items.map((item, index) => {
          const previous = items[index - 1];
          return (
            <Fragment key={item.id}>
              {previous && compareGroups(previous, item) !== 0 && (
                <hr className="mx-3 my-1 border-line" />
              )}
              <NotificationRow
                item={item}
                kinds={kinds}
                loading={loading}
                now={now}
                onMarkRead={() => markRead(item.id)}
                onOpen={() => openNotification(item, navigate)}
              />
            </Fragment>
          );
        })}
      </section>
    </div>
  );
}
