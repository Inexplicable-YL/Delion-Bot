import { useQuery } from '@tanstack/react-query';
import { ClockIcon } from '@heroicons/react/24/outline';
import type { NavTarget } from '../../module';
import { formatScheduleDate, scheduleListQuery } from '../../../modules/schedule/view';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../../../ui/DropdownMenu';
import { IconButton } from '../../../ui/IconButton';
import { t } from '../../../core/protocol/i18n';

export function useSessionSchedules(sessionId: string | null, enabled = true) {
  return (
    useQuery({
      ...scheduleListQuery,
      enabled: enabled && sessionId !== null,
      select: (tasks) =>
        tasks.filter((task) => task.nextAt && task.session?.sessionId === sessionId),
    }).data ?? []
  );
}

export function SessionSchedules({
  sessionId,
  navigate,
}: {
  sessionId: string;
  navigate: (target: NavTarget) => void;
}) {
  const tasks = useSessionSchedules(sessionId);
  if (!tasks.length) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton
          aria-label={t('shell.scheduled_tasks_for_this')}
          className="desktop-no-drag"
          title={t('shell.scheduled_tasks_for_this')}
        >
          <ClockIcon />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-w-xs">
        {tasks.map((task) => (
          <DropdownMenuItem
            key={task.id}
            onSelect={() => navigate({ page: 'schedule', taskId: task.id })}
          >
            <span className="min-w-0">
              <span className="block truncate">{task.title}</span>
              {task.nextAt && (
                <span className="block text-ui-caption text-ink-2 tabular-nums">
                  {formatScheduleDate(task.nextAt)}
                </span>
              )}
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
