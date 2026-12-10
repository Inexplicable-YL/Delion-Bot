import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type ScheduleLayout = 'list' | 'calendar';

interface SchedulePreferences {
  layout: ScheduleLayout;
}

export const useSchedulePreferences = create<SchedulePreferences>()(
  persist((): SchedulePreferences => ({ layout: 'list' }), {
    name: 'delion.schedule.preferences',
    version: 1,
  }),
);
