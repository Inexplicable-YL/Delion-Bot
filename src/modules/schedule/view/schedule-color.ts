import type { CSSProperties } from 'react';
import { calendarEventColors, type CalendarEventColor } from '../../todo/contract';

const colorLabels: Record<CalendarEventColor, string> = {
  rose: '玫红',
  peach: '杏橙',
  sand: '沙黄',
  sage: '草绿',
  teal: '湖青',
  blue: '雾蓝',
  lilac: '藕紫',
  slate: '石墨',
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
