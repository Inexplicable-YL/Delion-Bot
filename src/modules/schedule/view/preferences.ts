import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { ScheduleSort } from './schedule-format';

export type ScheduleLayout = 'list' | 'calendar';

interface SchedulePreferences {
  recommendations: boolean;
  layout: ScheduleLayout;
  sort: ScheduleSort;
}

export const useSchedulePreferences = create<SchedulePreferences>()(
  persist((): SchedulePreferences => ({ recommendations: true, layout: 'list', sort: 'default' }), {
    name: 'nisyro.schedule.preferences',
    version: 2,
  }),
);
