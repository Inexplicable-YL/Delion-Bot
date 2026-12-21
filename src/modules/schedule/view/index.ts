import { ClockIcon } from '@heroicons/react/24/outline';
import { defineView } from '../../../app/module';
import { SchedulePage } from './SchedulePage';

export { useSchedulePreferences } from './preferences';
export { scheduleListQuery } from './client';
export { formatScheduleDate } from './schedule-format';

export const scheduleView = defineView({
  pages: {
    schedule: {
      component: SchedulePage,
      nav: { label: 'schedule.automate_tasks', icon: ClockIcon },
    },
  },
});
