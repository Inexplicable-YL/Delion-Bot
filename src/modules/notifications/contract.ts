import { z } from 'zod';
import { defineContract } from '../../core/protocol/contract';
import type { NavTarget } from '../../app/module';

export type NotificationTarget = NavTarget | { url: string };

export interface NotificationItem {
  id: string;
  source: string;
  titleKey: string;
  body: string;
  createdAt: string;
  readAt: string | null;
  target: NotificationTarget;
}

export interface NotificationState {
  items: readonly NotificationItem[];
  totalCount: number;
  unreadCount: number;
  snoozedUntil: string | null;
  refresh: Record<string, { lastSuccessAt: string | null; error: string | null }>;
}

const state = z.custom<NotificationState>();
const sources = z.array(z.string().min(1).max(40)).min(1).optional();

export const notificationsContract = defineContract(
  'notifications',
  {
    state: { input: sources, output: state },
    refresh: { input: z.undefined(), output: state },
    markRead: { input: z.string().min(1).max(1000), output: state },
    markAllRead: { input: sources, output: state },
    setSnooze: { input: z.string().datetime().nullable(), output: state },
  },
  {
    state,
    arrived: z.custom<{
      id: string;
      source: string;
      target: NotificationTarget;
      muted: boolean;
    }>(),
    open: z.custom<{ id: string; target: NotificationTarget }>(),
  },
);

declare module '../../app/module' {
  interface NavTargets {
    notifications: {};
  }
}
