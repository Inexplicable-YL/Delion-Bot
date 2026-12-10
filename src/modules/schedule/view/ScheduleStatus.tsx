import { StatusPill } from '../../../ui/StatusPill';
import type { ScheduleTask } from '../contract';
import { scheduleStatus, taskStatusLabels } from './schedule-format';

export function ScheduleStatus({ task }: { task: ScheduleTask }) {
  const status = scheduleStatus(task);
  return (
    <StatusPill tone={task.running || status !== 'enabled' ? 'neutral' : 'green'}>
      {task.running
        ? task.lastDelivery?.status === 'pending'
          ? '等待投递'
          : '执行中'
        : taskStatusLabels[status]}
    </StatusPill>
  );
}
