import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query';
import { ArrowUpRightIcon, ClockIcon } from '@heroicons/react/24/outline';
import type { Navigate } from '../../../app/module';
import { errorMessage } from '../../../core/protocol/contract';
import { ErrorText } from '../../../ui/Alert';
import { Button } from '../../../ui/Button';
import { Card } from '../../../ui/Card';
import { EmptyState } from '../../../ui/EmptyState';
import { Skeleton } from '../../../ui/Skeleton';
import { cn } from '../../../ui/cn';
import type { ScheduleSession } from '../contract';
import { scheduleClient } from './client';
import { deliveryStatusLabels, formatScheduleDate } from './schedule-format';

export function LinkedScheduleChat({
  session,
  navigate,
}: {
  session: ScheduleSession;
  navigate: Navigate;
}) {
  const link = useQuery({
    queryKey: ['schedule', 'session', session.sessionId],
    queryFn: () => scheduleClient.session(session.sessionId),
  });
  const open = useMutation({
    mutationFn: async () => {
      const target = await scheduleClient.session(session.sessionId);
      navigate({ page: 'chat', ...target });
    },
  });
  return (
    <div className="grid min-w-0">
      <Button
        className="max-w-full justify-self-start px-0"
        size="sm"
        variant="link"
        disabled={!link.data || open.isPending}
        onClick={() => open.mutate()}
      >
        <span className="truncate">{link.data?.title || session.title || '打开对话'}</span>
        <ArrowUpRightIcon />
      </Button>
      {(link.isError || open.isError) && (
        <p className="text-ui-caption text-ink-2">对话不可用或已归档</p>
      )}
    </div>
  );
}

export function DeliveryHistory({ taskId, navigate }: { taskId: string; navigate: Navigate }) {
  const history = useInfiniteQuery({
    queryKey: ['schedule', 'history', taskId],
    queryFn: ({ pageParam }) => scheduleClient.history({ id: taskId, offset: pageParam }),
    initialPageParam: 0,
    getNextPageParam: (page) => page.nextOffset ?? undefined,
  });
  const items = history.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <section className="grid min-w-0 gap-app-gap">
      {history.isPending && (
        <Skeleton
          className="h-row-comfy rounded-card"
          role="status"
          aria-label="正在读取运行记录"
        />
      )}
      {history.isError && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <ErrorText>{errorMessage(history.error)}</ErrorText>
          <Button variant="secondary" size="sm" onClick={() => void history.refetch()}>
            重试
          </Button>
        </div>
      )}
      {history.isSuccess && items.length === 0 && (
        <Card>
          <EmptyState
            icon={ClockIcon}
            title="暂无运行记录"
            description="任务首次投递后，记录会显示在这里。"
          />
        </Card>
      )}
      {items.length > 0 && (
        <Card asChild>
          <ul className="divide-y divide-line">
            {items.map((item) => {
              const at = item.deliveredAt ?? item.scheduledAt;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    className="grid w-full min-w-0 cursor-pointer gap-2 px-card-ui py-3 text-left transition-colors duration-base hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-ink disabled:pointer-events-none"
                    disabled={!item.session}
                    onClick={() =>
                      item.session &&
                      navigate({
                        page: 'chat',
                        projectId: item.session.projectId,
                        sessionId: item.session.sessionId,
                      })
                    }
                  >
                    <span className="flex flex-wrap items-center justify-between gap-2">
                      <time className="text-ui-headline tabular-nums" dateTime={at}>
                        {formatScheduleDate(at)}
                      </time>
                      <span
                        className={cn(
                          'text-ui-body',
                          item.status === 'failed' ? 'text-danger' : 'text-ink-2',
                        )}
                      >
                        {item.source === 'manual' ? '手动运行' : '按计划运行'} ·{' '}
                        {deliveryStatusLabels[item.status]}
                      </span>
                    </span>
                    {item.reply && (
                      <span className="overflow-hidden whitespace-nowrap mask-r-from-80% text-ui-body text-ink">
                        {item.reply}
                      </span>
                    )}
                    {item.error && (
                      <span className="wrap-anywhere text-ui-body text-danger">{item.error}</span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        </Card>
      )}
      {history.hasNextPage && (
        <Button
          className="justify-self-center"
          disabled={history.isFetchingNextPage}
          onClick={() => void history.fetchNextPage()}
          variant="secondary"
          size="sm"
        >
          {history.isFetchingNextPage ? '正在读取…' : '加载更多'}
        </Button>
      )}
      {!history.hasNextPage && items.length === 100 && (
        <p className="text-center text-ui-body text-ink-2">每项任务保留最近 100 条记录。</p>
      )}
    </section>
  );
}
