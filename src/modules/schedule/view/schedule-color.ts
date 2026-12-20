import type { CSSProperties } from 'react';
import { calendarEventColors, type CalendarEventColor } from '../contract';

const colorLabels: Record<CalendarEventColor, string> = {
  rose: 'schedule.rose_red',
  peach: 'schedule.apricot_orange',
  sand: 'schedule.sandy_yellow',
  sage: 'schedule.green_grass',
  teal: 'schedule.huqing',
  blue: 'schedule.mist_blue',
  lilac: 'schedule.lotus_root_purple',
  slate: 'schedule.graphite',
};

export const schedulePalette = calendarEventColors.map((key) => ({
  key,
  label: colorLabels[key],
}));

export function scheduleColorStyle(key: CalendarEventColor): CSSProperties {
  return {
    backgroundColor: `var(--cal-${key}-bg)`,
    color: `var(--cal-${key}-text)`,
  };
}
