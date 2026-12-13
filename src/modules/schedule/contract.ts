import { z } from 'zod';
import { permissionModeSchema } from '../../core/protocol/agent';
import { defineContract } from '../../core/protocol/contract';

export const calendarEventColors = [
  'rose',
  'peach',
  'sand',
  'sage',
  'teal',
  'blue',
  'lilac',
  'slate',
] as const;

export type CalendarEventColor = (typeof calendarEventColors)[number];

const id = z.uuid();
const projectId = id.nullable();
const date = z.iso.datetime();

const presets = ['once', 'minutes', 'hours', 'daily', 'weekdays', 'weekly', 'monthly'] as const;
export const scheduleFrequencies = [...presets, 'custom'] as const;
export const scheduleWeekdays = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const;

export const scheduleTimingSchema = z.discriminatedUnion('frequency', [
  z.object({
    frequency: z.enum(presets),
    start: z.iso.datetime({ local: true }).regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/),
    timeZone: z.string().trim().min(1).max(100),
    interval: z.number().int().min(1).max(999),
    weekdays: z.array(z.enum(scheduleWeekdays)).max(7),
    monthDay: z.number().int().min(1).max(31),
  }),
  z.object({
    frequency: z.literal('custom'),
    rule: z.string().trim().min(1).max(2000),
    timeZone: z.string().trim().min(1).max(100).optional(),
  }),
]);

export const scheduleTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('existing'), sessionId: id }),
  z.object({ kind: z.enum(['new', 'reused']), projectId }),
]);

const colorSchema = z.enum(calendarEventColors);
const permissionSchema = permissionModeSchema.nullable();
const scheduleFieldsBase = z.object({
  title: z.string().trim().min(1).max(200),
  prompt: z.string().trim().min(1).max(20_000),
  timing: scheduleTimingSchema,
  target: scheduleTargetSchema,
  color: colorSchema,
  permission: permissionSchema,
});

export const scheduleFieldsSchema = scheduleFieldsBase.extend({
  color: colorSchema.default('slate'),
  permission: permissionSchema.default(null),
});

const session = z.object({ sessionId: id, projectId, title: z.string() });
const delivery = z.object({
  id,
  scheduledAt: date,
  startedAt: date,
  deliveredAt: date.nullable(),
  status: z.enum(['pending', 'delivered', 'failed']),
  source: z.enum(['manual', 'scheduled']),
  session: session.nullable(),
  error: z.string().nullable(),
  reply: z.string().nullable().optional(),
});
const task = scheduleFieldsSchema.extend({
  id,
  revision: z.number(),
  enabled: z.boolean(),
  nextAt: date.nullable(),
  session: session.nullable(),
  lastDelivery: delivery.nullable(),
  running: z.boolean(),
  updatedAt: date.nullable(),
});

export type ScheduleFields = z.infer<typeof scheduleFieldsSchema>;
export type ScheduleTiming = z.infer<typeof scheduleTimingSchema>;
export type ScheduleTarget = z.infer<typeof scheduleTargetSchema>;
export type ScheduleSession = z.infer<typeof session>;
export type ScheduleDelivery = z.infer<typeof delivery>;
export type ScheduleTask = z.infer<typeof task>;

export const scheduleEditSchema = z.object({
  id,
  revision: z.number().int(),
  patch: scheduleFieldsBase.partial().extend({ enabled: z.boolean().optional() }),
});

export const scheduleContract = defineContract(
  'schedule',
  {
    state: { input: z.undefined(), output: z.array(task) },
    create: { input: scheduleFieldsSchema, output: task },
    edit: { input: scheduleEditSchema, output: task },
    remove: { input: id, output: z.void() },
    clearEnded: { input: z.undefined(), output: z.number() },
    run: { input: id, output: z.void() },
    preview: { input: scheduleTimingSchema, output: date },
    occurrences: {
      input: z.object({ from: date, to: date }),
      output: z.array(z.object({ id, firstAt: date, lastAt: date })),
    },
    sessions: { input: projectId, output: z.array(session) },
    session: { input: id, output: session },
    history: {
      input: z.object({ id, offset: z.number().int().nonnegative() }),
      output: z.object({ items: z.array(delivery), nextOffset: z.number().nullable() }),
    },
  },
  { state: z.undefined(), history: z.undefined() },
);

declare module '../../app/module' {
  interface NavTargets {
    schedule: { taskId?: string };
  }
}
