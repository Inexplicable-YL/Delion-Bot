import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { EllipsisHorizontalIcon, PlayIcon, TrashIcon } from '@heroicons/react/24/outline';
import type { Navigate } from '../../../app/module';
import { errorMessage } from '../../../core/protocol/contract';
import { ErrorText } from '../../../ui/Alert';
import {
  ConfirmDialog,
  Dialog,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '../../../ui/Dialog';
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

export function ScheduleTaskDialog({
  task,
  navigate,
  onClose,
  onSaved,
}: {
  task?: ScheduleTask;
  navigate: Navigate;
  onClose: () => void;
  onSaved?: (task: ScheduleTask) => void;
}) {
  const queryClient = useQueryClient();
  const now = useNow(1_000, Boolean(task?.lastDelivery));
  const draft = useScheduleDrafts((state) => (task ? state.entries[task.id] : undefined));
  const [tab, setTab] = useState<(typeof tabs)[number]>('rule');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const action = useMutation({
    mutationFn: async (kind: 'run' | 'toggle' | 'remove') => {
      if (!task) return;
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
        if (task) useScheduleDrafts.getState().clear(task.id);
        onClose();
        showToast({ variant: 'success', title: '已删除任务' });
      }
      if (kind === 'run') setTab('history');
      void queryClient.invalidateQueries({ queryKey: scheduleListQuery.queryKey });
    },
  });
  const locked = action.isPending || Boolean(task?.running);
  const actionsDisabled = locked || Boolean(draft);
  const canRunAt = task?.lastDelivery ? Date.parse(task.lastDelivery.startedAt) + 60_000 : null;
  const onCooldown = canRunAt !== null && now < canRunAt;
  const error = action.error ? errorMessage(action.error) : null;
  const session = task
    ? task.target.kind === 'new'
      ? task.lastDelivery?.session
      : task.session
    : undefined;
  const notice = Boolean(task?.running) || (onCooldown && !locked) || Boolean(error);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        size="xl"
        aria-describedby={undefined}
        className="flex min-h-0 flex-col overflow-hidden p-0"
      >
        <div className="shrink-0 border-b border-line px-card-ui pt-card-ui pb-3">
          <DialogHeader>
            <DialogTitle className="min-w-0 truncate">
              {task ? task.title : '新建自动化任务'}
            </DialogTitle>
            <div className="flex shrink-0 items-center gap-1">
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
              <DialogClose />
            </div>
          </DialogHeader>
          {task && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <ScheduleStatus task={task} />
                {task.nextAt && (
                  <span className="text-ui-callout text-ink-2 tabular-nums">
                    下次 <time dateTime={task.nextAt}>{formatScheduleDate(task.nextAt)}</time>
                  </span>
                )}
              </div>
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
          )}
          {task && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <SegmentedControl
                aria-label="任务详情"
                className="[&_button]:font-normal"
                options={tabs}
                labels={tabLabels}
                value={tab}
                onChange={setTab}
              />
              {session ? (
                <LinkedScheduleChat session={session} navigate={navigate} />
              ) : task.target.kind === 'reused' ? (
                <span className="text-ui-callout text-ink-2">首次运行时创建对话</span>
              ) : null}
            </div>
          )}
        </div>
        {notice && !confirmDelete && (
          <div className="grid shrink-0 gap-2 px-card-ui pt-3">
            {task?.running && (
              <p role="status" className="rounded-control bg-inset p-3 text-ui-callout text-ink-2">
                {task.lastDelivery?.status === 'pending'
                  ? '正在等待会话接收任务。'
                  : 'Agent 正在对话中处理这次任务。'}
              </p>
            )}
            {canRunAt !== null && onCooldown && !locked && (
              <p className="text-ui-caption text-ink-2 tabular-nums">
                可在 {formatScheduleDate(new Date(canRunAt).toISOString())} 后再次运行。
              </p>
            )}
            {error && <ErrorText>{error}</ErrorText>}
          </div>
        )}
        <div className="flex min-h-0 flex-1 flex-col">
          {task && tab === 'history' ? (
            <div className="min-h-0 flex-1 overflow-y-auto px-card-ui py-4">
              <DeliveryHistory taskId={task.id} navigate={navigate} />
            </div>
          ) : (
            <ScheduleEditor
              task={task}
              locked={locked}
              onCancel={onClose}
              onSaved={(saved) => {
                onSaved?.(saved);
                onClose();
              }}
            />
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
      </DialogContent>
    </Dialog>
  );
}
