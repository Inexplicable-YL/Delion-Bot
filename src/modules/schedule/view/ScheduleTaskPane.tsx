import { useId, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ChevronLeftIcon,
  EllipsisHorizontalIcon,
  PlayIcon,
  TrashIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import type { Navigate } from '../../../app/module';
import { errorMessage } from '../../../core/protocol/contract';
import { ErrorText } from '../../../ui/Alert';
import { ConfirmDialog } from '../../../ui/Dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../../../ui/DropdownMenu';
import { IconButton } from '../../../ui/IconButton';
import { SegmentedControl } from '../../../ui/SegmentedControl';
import { Switch } from '../../../ui/Switch';
import { showToast } from '../../../ui/Toast';
import { useNow } from '../../../ui/use-now';
import type { ScheduleTask } from '../contract';
import { scheduleClient, scheduleListQuery } from './client';
import { DeliveryHistory, LinkedScheduleChat } from './DeliveryHistory';
import { useScheduleDrafts } from './drafts';
import { ScheduleEditor } from './ScheduleEditor';
import { formatScheduleDate, scheduleStatus } from './schedule-format';
import { ScheduleStatus } from './ScheduleStatus';

const tabs = ['rule', 'history'] as const;
const tabLabels = { rule: '任务规则', history: '运行记录' };

export function ScheduleTaskPane({
  task,
  navigate,
  onClose,
}: {
  task: ScheduleTask;
  navigate: Navigate;
  onClose: () => void;
}) {
  const headingId = useId();
  const queryClient = useQueryClient();
  const now = useNow(1_000, Boolean(task.lastDelivery));
  const draft = useScheduleDrafts((state) => state.entries[task.id]);
  const [tab, setTab] = useState<(typeof tabs)[number]>('rule');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const action = useMutation({
    mutationFn: async (kind: 'run' | 'toggle' | 'remove') => {
      if (kind === 'run') await scheduleClient.run(task.id);
      if (kind === 'toggle')
        await scheduleClient.edit({
          id: task.id,
          revision: task.revision,
          patch: { enabled: !task.enabled },
        });
      if (kind === 'remove') await scheduleClient.remove(task.id);
    },
    onSuccess: (_result, kind) => {
      if (kind === 'remove') {
        useScheduleDrafts.getState().clear(task.id);
        onClose();
        showToast({ variant: 'success', title: '已删除任务' });
      }
      if (kind === 'run') setTab('history');
      void queryClient.invalidateQueries({ queryKey: scheduleListQuery.queryKey });
    },
  });
  const locked = action.isPending || task.running;
  const actionsDisabled = locked || Boolean(draft);
  const canRunAt = task.lastDelivery && Date.parse(task.lastDelivery.startedAt) + 60_000;
  const onCooldown = canRunAt !== null && now < canRunAt;
  const error = action.error ? errorMessage(action.error) : null;
  const session = task.target.kind === 'new' ? task.lastDelivery?.session : task.session;
  const linkedChat = (session || task.target.kind === 'reused') && (
    <footer className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2 text-ui-callout text-ink-2">
      <span>{task.target.kind === 'new' ? '最近运行对话' : '关联对话'}</span>
      {session ? (
        <LinkedScheduleChat session={session} navigate={navigate} />
      ) : (
        <span>首次运行时创建</span>
      )}
    </footer>
  );
  return (
    <section
      aria-labelledby={headingId}
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface @4xl:border-l @4xl:border-line"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented || confirmDelete) return;
        event.preventDefault();
        onClose();
      }}
    >
      <div className="mx-auto flex min-h-0 w-full max-w-reading flex-1 flex-col gap-app-gap p-app pb-0">
        <header className="grid min-w-0 shrink-0 gap-3">
          <div className="flex min-w-0 items-center gap-2">
            <IconButton
              aria-label="返回任务列表"
              size="sm"
              className="@4xl:hidden"
              onClick={onClose}
            >
              <ChevronLeftIcon />
            </IconButton>
            <h2 id={headingId} className="min-w-0 flex-1 wrap-anywhere text-ui-title-1">
              {task.title}
            </h2>
            {task && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <IconButton aria-label="更多任务操作" size="sm">
                    <EllipsisHorizontalIcon />
                  </IconButton>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    disabled={actionsDisabled || onCooldown}
                    onSelect={() => action.mutate('run')}
                  >
                    <PlayIcon />
                    立即运行
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={actionsDisabled}
                    onSelect={() => {
                      action.reset();
                      setConfirmDelete(true);
                    }}
                  >
                    <TrashIcon />
                    删除任务
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            <IconButton
              aria-label="关闭任务详情"
              size="sm"
              className="hidden @4xl:inline-flex"
              onClick={onClose}
            >
              <XMarkIcon />
            </IconButton>
          </div>
          {task && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <ScheduleStatus task={task} />
                {task.nextAt && (
                  <span className="text-ui-callout text-ink-2 tabular-nums">
                    下次 <time dateTime={task.nextAt}>{formatScheduleDate(task.nextAt)}</time>
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <SegmentedControl
                  aria-label="任务详情"
                  className="[&_button]:font-normal"
                  options={tabs}
                  labels={tabLabels}
                  value={tab}
                  onChange={setTab}
                />
                {scheduleStatus(task) !== 'ended' && (
                  <div className="flex items-center gap-2 text-ui-callout text-ink-2">
                    <span>启用</span>
                    <Switch
                      label="启用任务"
                      checked={task.enabled}
                      disabled={actionsDisabled}
                      onChange={() => action.mutate('toggle')}
                    />
                  </div>
                )}
              </div>
            </>
          )}
        </header>
        {task.running && (
          <p role="status" className="rounded-control bg-inset p-3 text-ui-callout text-ink-2">
            {task.lastDelivery?.status === 'pending'
              ? '正在等待会话接收任务。'
              : 'Agent 正在对话中处理这次任务。'}
          </p>
        )}
        {onCooldown && !locked && (
          <p className="text-ui-caption text-ink-2 tabular-nums">
            可在 {formatScheduleDate(new Date(canRunAt).toISOString())} 后再次运行。
          </p>
        )}
        {!confirmDelete && error && <ErrorText>{error}</ErrorText>}
        {tab === 'rule' ? (
          <ScheduleEditor task={task} locked={locked}>
            {linkedChat}
          </ScheduleEditor>
        ) : (
          <>
            <div className="-mx-app-inset min-h-0 flex-1 overflow-y-auto px-app-inset py-1">
              <DeliveryHistory taskId={task.id} navigate={navigate} />
            </div>
            {linkedChat}
          </>
        )}
      </div>
      {task && (
        <ConfirmDialog
          open={confirmDelete}
          onOpenChange={setConfirmDelete}
          title="删除自动化任务"
          description={`将删除「${task.title}」和它的投递记录，相关对话会保留。`}
          confirmLabel="删除任务"
          destructive
          busy={action.isPending}
          error={error}
          onConfirm={() => action.mutate('remove')}
        />
      )}
    </section>
  );
}
