import { z } from 'zod';

export const COLD_START_COOLDOWN_MS = 6 * 60 * 60 * 1000;

const integer = z
  .union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
  .pipe(z.int().nonnegative());
const toggle = z.strictObject({ enabled: z.boolean().optional() });
const periodic = toggle.extend({
  intervals: z.array(integer.pipe(z.int().positive())).min(1).max(32).optional(),
});
const prefixes = z.array(z.string().trim().min(1)).max(128);
export const reminderSchema = z.strictObject({
  disabledModelPrefixes: prefixes.optional(),
  criticalOnlyModelPrefixes: prefixes.optional(),
  secretNames: z
    .array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,126}$/))
    .max(64)
    .optional(),
  providers: z
    .strictObject({
      'ask-user-guidance': toggle.optional(),
      'skill-catalog': toggle.extend({ cooldownMs: integer.optional() }).optional(),
      'skill-evolution': periodic.optional(),
      'todo-state': periodic
        .extend({
          staleUserMessages: integer.pipe(z.int().positive()).optional(),
          completionTurns: integer.pipe(z.int().positive()).optional(),
        })
        .optional(),
      'media-output': periodic.optional(),
      'async-audit': periodic.optional(),
      'secret-env': toggle.optional(),
      'background-tasks': periodic.optional(),
    })
    .optional(),
});

export type ReminderConfig = z.output<typeof reminderSchema>;
export type ReminderMode = 'off' | 'critical' | 'all';

export function reminderConfig(raw = process.env.NISYRO_SYSTEM_REMINDERS): ReminderConfig {
  if (!raw) return {};
  try {
    return reminderSchema.parse(JSON.parse(raw));
  } catch {
    console.warn('Invalid NISYRO_SYSTEM_REMINDERS configuration. Using default reminders.');
    return {};
  }
}

export function reminderMode(
  config: ReminderConfig,
  model: { id: string; provider: string },
): ReminderMode {
  const matches = (prefix: string) =>
    model.id.startsWith(prefix) || `${model.provider}/${model.id}`.startsWith(prefix);
  if (config.disabledModelPrefixes?.some(matches)) return 'off';
  if (config.criticalOnlyModelPrefixes?.some(matches)) return 'critical';
  return 'all';
}

export interface ReminderPolicy {
  enabled?: boolean;
  intervals?: readonly number[];
  cooldownMs?: number;
}

export function findReminderPolicy(
  config: ReminderConfig,
  name: string,
): ReminderPolicy | undefined {
  const providers: Readonly<Record<string, ReminderPolicy | undefined>> = config.providers ?? {};
  return Object.hasOwn(providers, name) ? providers[name] : undefined;
}

export function effectiveInterval(
  level: number,
  override: readonly number[] | undefined,
  defaults: readonly number[],
) {
  const intervals = override?.length ? override : defaults;
  return intervals[Math.min(level, intervals.length - 1)];
}
