import { t as i18nT } from '../../../core/protocol/i18n';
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
import { showToast } from '../../../ui/Toast';
import { useNow } from '../../../ui/use-now';
import type { ScheduleTask } from '../contract';
import { scheduleClient, scheduleListQuery } from './client';
import { DeliveryHistory, LinkedScheduleChat } from './DeliveryHistory';
import { useScheduleDrafts } from './drafts';
import { ScheduleEditor } from './ScheduleEditor';
import { formatScheduleDate, scheduleStateLabel } from './schedule-format';

const tabs = ['rule', 'history'] as const;
const tabLabels = { rule: 'schedule.task_rules', history: 'schedule.operation_record' };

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
  const [dialogBoundary, setDialogBoundary] = useState<HTMLDivElement | null>(null);
  const action = useMutation({
    mutationFn: async (kind: 'run' | 'remove') => {
      if (!task) return;
      if (kind === 'run') await scheduleClient.run(task.id);
      if (kind === 'remove') await scheduleClient.remove(task.id);
    },
    onSuccess: (_result, kind) => {
      if (kind === 'remove') {
        if (task) useScheduleDrafts.getState().clear(task.id);
        onClose();
        showToast({ variant: 'success', title: i18nT('schedule.task_deleted') });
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
        ref={setDialogBoundary}
        size="xl"
        aria-describedby={undefined}
        className="flex max-h-task-dialog min-h-0 flex-col overflow-hidden p-0"
      >
        <div className="shrink-0 border-b border-line px-card-ui pt-card-ui pb-3">
          <DialogHeader>
            <DialogTitle className="min-w-0 truncate">
              {task ? task.title : i18nT('schedule.create_new_automation_task')}
            </DialogTitle>
            <div className="flex shrink-0 items-center gap-1">
              {task && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <IconButton aria-label={i18nT('schedule.more_task_operations')} size="sm">
                      <EllipsisHorizontalIcon />
                    </IconButton>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" collisionBoundary={dialogBoundary}>
                    <DropdownMenuItem
                      disabled={actionsDisabled || onCooldown}
                      onSelect={() => action.mutate('run')}
                    >
                      <PlayIcon />
                      {i18nT('schedule.run_now')}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={actionsDisabled}
                      onSelect={() => {
                        action.reset();
                        setConfirmDelete(true);
                      }}
                    >
                      <TrashIcon />
                      {i18nT('schedule.delete_task')}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
              <DialogClose />
            </div>
          </DialogHeader>
          {task && (
            <div className="mt-2 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-ui-callout text-ink-2">
              <span className="text-ink">{scheduleStateLabel(task)}</span>
              {task.nextAt && (
                <span className="tabular-nums">
                  {i18nT('schedule.next_time')}
                  <time dateTime={task.nextAt}>{formatScheduleDate(task.nextAt)}</time>
                </span>
              )}
            </div>
          )}
          {task && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <SegmentedControl
                aria-label={i18nT('schedule.mission_details')}
                className="[&_button]:font-normal"
                options={tabs}
                labels={{
                  rule: i18nT(tabLabels.rule),
                  history: i18nT(tabLabels.history),
                }}
                value={tab}
                onChange={setTab}
              />
              {session ? (
                <LinkedScheduleChat session={session} navigate={navigate} />
              ) : task.target.kind === 'reused' ? (
                <span className="text-ui-callout text-ink-2">
                  {i18nT('schedule.create_conversation_on_first')}
                </span>
              ) : null}
            </div>
          )}
        </div>
        {notice && !confirmDelete && (
          <div className="grid shrink-0 gap-2 px-card-ui pt-3">
            {task?.running && (
              <p role="status" className="rounded-control bg-inset p-3 text-ui-callout text-ink-2">
                {task.lastDelivery?.status === 'pending'
                  ? i18nT('schedule.waiting_for_session_to')
                  : i18nT('schedule.the_agent_is_handling')}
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
              dialogBoundary={dialogBoundary}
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
            title={i18nT('schedule.delete_automated_tasks')}
            description={i18nT('schedule.and_its_delivery_records', { value0: task.title })}
            confirmLabel={i18nT('schedule.delete_task')}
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
