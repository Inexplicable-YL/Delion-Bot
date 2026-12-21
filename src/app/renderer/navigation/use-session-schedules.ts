import { useQuery } from '@tanstack/react-query';
import { scheduleListQuery } from '../../../modules/schedule/view';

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
