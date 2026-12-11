import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { ScheduleSort } from './schedule-format';

export type ScheduleLayout = 'list' | 'calendar';

interface SchedulePreferences {
  layout: ScheduleLayout;
  sort: ScheduleSort;
}

export const useSchedulePreferences = create<SchedulePreferences>()(
  persist((): SchedulePreferences => ({ layout: 'list', sort: 'default' }), {
    name: 'delion.schedule.preferences',
    version: 2,
  }),
);
