import { isAbsolute, resolve } from 'node:path';
import { z } from 'zod';
import { credentialVariable } from './inherited-environment';
import {
  defaultSessionPreferences,
  sessionPreferencesSchema,
  type SessionPreferences,
} from '../../protocol/session-preferences';
import { reminderSchema, type ReminderConfig } from '../context/system-reminder/policy';

export const sessionKeys = Object.keys(defaultSessionPreferences) as (keyof SessionPreferences)[];
export const timeoutSchema = z.strictObject({
  firstEventMs: z.int().positive().max(2147483647).optional(),
  idleMs: z.int().positive().max(2147483647).optional(),
  requestMs: z.int().positive().max(2147483647).optional(),
});
export type TimeoutValues = z.output<typeof timeoutSchema>;
const variableName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,126}$/);
const variableValue = z
  .string()
  .max(8192)
  .refine((value) => !value.includes('\0'))
  .nullable();
export const internalVariable =
  /^(?:NISYRO_|ELECTRON_|NODE_OPTIONS$|NODE_CHANNEL_|NODE_EXTRA_CA_CERTS$|LD_|DYLD_|BASH_ENV$|ENV$|ZDOTDIR$|COMSPEC$|SHELL$|PATH$|PATHEXT$|SYSTEMROOT$|WINDIR$|HOME$|USERPROFILE$|__PROTO__$|PROTOTYPE$|CONSTRUCTOR$)/i;

export type Issue = {
  field: string;
  reason:
    | 'invalid'
    | 'unknown'
    | 'restricted'
    | 'syntax'
    | 'version'
    | 'unreadable'
    | 'tooLarge'
    | 'invalidPath';
};
const approval = z.strictObject({
  project: z
    .string()
    .regex(/^[a-fA-F0-9]{64}$/)
    .optional(),
  local: z
    .string()
    .regex(/^[a-fA-F0-9]{64}$/)
    .optional(),
});
export interface Values {
  trustedProjects: Map<string, z.output<typeof approval>>;
  application: Record<string, unknown>;
  session: Partial<SessionPreferences>;
  timeouts: TimeoutValues;
  environment: Record<string, string | null>;
  reminders?: ReminderConfig;
  modelTimeouts: Record<string, TimeoutValues>;
  issues: Issue[];
}
function empty(): Values {
  return {
    trustedProjects: new Map(),
    application: {},
    session: {},
    timeouts: {},
    modelTimeouts: {},
    environment: {},
    issues: [],
  };
}
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function entries(value: unknown, field: string, issues: Issue[]) {
  if (value === undefined) return [];
  if (object(value)) return Object.entries(value);
  issues.push({ field, reason: 'invalid' });
  return [];
}
function parseSession(values: Values, key: string, value: unknown, field: string, project = false) {
  const shape = sessionPreferencesSchema.shape;
  if (!Object.hasOwn(shape, key)) return values.issues.push({ field, reason: 'unknown' });
  if (project && (key === 'permission' || key === 'nativeDelete'))
    return values.issues.push({ field, reason: 'restricted' });
  const parsed = shape[key as keyof SessionPreferences].safeParse(value);
  if (parsed.success) Object.assign(values.session, { [key]: parsed.data });
  else values.issues.push({ field, reason: 'invalid' });
}

export function parsePreferences(text: string, project = false): Values {
  const values = empty();
  const { issues } = values;
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    issues.push({ field: '$', reason: 'syntax' });
    return values;
  }
  if (!object(data) || (data.version !== undefined && data.version !== 1)) {
    issues.push({ field: '$', reason: object(data) ? 'version' : 'invalid' });
    return values;
  }
  for (const field of Object.keys(data)) {
    if (field === 'version' || field === 'session') continue;
    if (
      ![
        'trustedProjects',
        'application',
        'environment',
        'timeouts',
        'reminders',
        'modelTimeouts',
      ].includes(field)
    )
      issues.push({ field, reason: 'unknown' });
    else if (project) issues.push({ field, reason: 'restricted' });
  }
  for (const [key, value] of entries(data.session, 'session', issues))
    parseSession(values, key, value, 'session.' + key, project);
  if (project) return values;
  for (const [root, entry] of entries(data.trustedProjects, 'trustedProjects', issues)) {
    const parsed = approval.safeParse(entry);
    if (!isAbsolute(root) || !parsed.success)
      issues.push({ field: 'trustedProjects.' + root, reason: 'invalid' });
    else values.trustedProjects.set(resolve(root), parsed.data);
  }
  values.application = Object.fromEntries(entries(data.application, 'application', issues));
  for (const [key, value] of entries(data.timeouts, 'timeouts', issues)) {
    const field = 'timeouts.' + key;
    if (!Object.hasOwn(timeoutSchema.shape, key)) issues.push({ field, reason: 'unknown' });
    else if (timeoutSchema.shape[key as keyof TimeoutValues].safeParse(value).success)
      Object.assign(values.timeouts, { [key]: value });
    else issues.push({ field, reason: 'invalid' });
  }
  for (const [key, value] of entries(data.modelTimeouts, 'modelTimeouts', issues)) {
    const result = timeoutSchema.safeParse(value);
    if (!key || key.length > 200 || key === '__proto__' || !result.success)
      issues.push({ field: 'modelTimeouts.' + key, reason: 'invalid' });
    else values.modelTimeouts[key] = result.data;
  }
  for (const [key, value] of entries(data.environment, 'environment', issues)) {
    const field = 'environment.' + key;
    if (!variableName.safeParse(key).success || !variableValue.safeParse(value).success)
      issues.push({ field, reason: 'invalid' });
    else if (internalVariable.test(key) || credentialVariable.test(key))
      issues.push({ field, reason: 'restricted' });
    else values.environment[key] = value as string | null;
  }
  if (data.reminders !== undefined) {
    const reminders = reminderSchema.safeParse(data.reminders);
    if (reminders.success) values.reminders = reminders.data;
    else issues.push({ field: 'reminders', reason: 'invalid' });
  }
  return values;
}

export function sessionVariable(key: keyof SessionPreferences) {
  return 'NISYRO_SESSION_' + key.replace(/[A-Z]/g, (letter) => '_' + letter).toUpperCase();
}
export const timeoutVariables = {
  firstEventMs: 'NISYRO_LLM_FIRST_EVENT_TIMEOUT_MS',
  idleMs: 'NISYRO_LLM_STREAM_IDLE_TIMEOUT_MS',
  requestMs: 'NISYRO_LLM_REQUEST_TIMEOUT_MS',
};

export function environmentPreferences(env: NodeJS.ProcessEnv) {
  const values = empty();
  for (const key of sessionKeys) {
    const field = sessionVariable(key);
    const raw = env[field];
    if (raw === undefined) continue;
    const fallback = defaultSessionPreferences[key];
    let value: unknown = raw;
    if (typeof fallback === 'boolean') {
      if (/^(true|1)$/i.test(raw)) value = true;
      if (/^(false|0)$/i.test(raw)) value = false;
    } else if (typeof fallback === 'number' && /^\d+$/.test(raw)) value = Number(raw);
    else if (key === 'defaultModel') {
      try {
        value = JSON.parse(raw);
      } catch {
        value = undefined;
      }
    }
    parseSession(values, key, value, field);
  }
  for (const [field, key] of [
    ['NISYRO_SYSTEM_REMINDERS', 'reminders'],
    ['NISYRO_LLM_MODEL_TIMEOUTS', 'modelTimeouts'],
  ] as const) {
    const raw = env[field];
    if (!raw) continue;
    try {
      const input: unknown = JSON.parse(raw);
      const parsed = parsePreferences(JSON.stringify({ [key]: input }));
      if (parsed.issues.length) values.issues.push({ field, reason: 'invalid' });
      if (key === 'reminders') values.reminders = parsed.reminders;
      else values.modelTimeouts = parsed.modelTimeouts;
    } catch {
      values.issues.push({ field, reason: 'syntax' });
    }
  }
  for (const [key, field] of Object.entries(timeoutVariables)) {
    const raw = env[field];
    if (raw === undefined) continue;
    const parsed = timeoutSchema.shape[key as keyof TimeoutValues].safeParse(Number(raw));
    if (parsed.success) Object.assign(values.timeouts, { [key]: parsed.data });
    else values.issues.push({ field, reason: 'invalid' });
  }
  return values;
}
