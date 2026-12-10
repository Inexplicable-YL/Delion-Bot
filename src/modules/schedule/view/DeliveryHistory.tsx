import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query';
import { ArrowUpRightIcon, ChevronDownIcon, ClockIcon } from '@heroicons/react/24/outline';
import type { Navigate } from '../../../app/module';
import { errorMessage } from '../../../core/protocol/contract';
import { ErrorText } from '../../../ui/Alert';
import { Button } from '../../../ui/Button';
import { Card } from '../../../ui/Card';
import { EmptyState } from '../../../ui/EmptyState';
import { Skeleton } from '../../../ui/Skeleton';
import { StatusPill } from '../../../ui/StatusPill';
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
      <header className="grid gap-1">
        <h3 className="text-ui-title-3">任务运行记录</h3>
      </header>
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
                <li className="grid min-w-0 gap-2 px-card-ui py-3" key={item.id}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <time className="text-ui-headline tabular-nums" dateTime={at}>
                      {formatScheduleDate(at)}
                    </time>
                    <StatusPill
                      tone={
                        item.status === 'failed'
                          ? 'red'
                          : item.status === 'delivered'
                            ? 'green'
                            : 'neutral'
                      }
                    >
                      {deliveryStatusLabels[item.status]}
                    </StatusPill>
                  </div>
                  <span className="text-ui-caption text-ink-2">
                    {item.source === 'manual' ? '手动运行' : '按计划运行'}
                  </span>
                  {item.prompt && (
                    <details className="group rounded-control bg-inset p-2.5 text-ui-callout">
                      <summary className="flex cursor-pointer list-none items-start justify-between gap-2 rounded-chip">
                        <span className="min-w-0 truncate group-open:text-ink-2 group-open:font-medium">
                          <span className="group-open:hidden">{item.prompt}</span>
                          <span className="hidden group-open:inline">运行指令</span>
                        </span>
                        <ChevronDownIcon className="size-4 shrink-0 text-ink-2 group-open:rotate-180" />
                      </summary>
                      <p className="pt-2 whitespace-pre-wrap wrap-anywhere">{item.prompt}</p>
                    </details>
                  )}
                  {item.error && <ErrorText className="wrap-anywhere">{item.error}</ErrorText>}
                  {item.session && (
                    <LinkedScheduleChat session={item.session} navigate={navigate} />
                  )}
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
        <p className="text-center text-ui-caption text-ink-2">每项任务保留最近 100 条记录。</p>
      )}
    </section>
  );
}
