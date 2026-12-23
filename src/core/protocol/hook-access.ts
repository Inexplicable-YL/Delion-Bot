import { z } from 'zod';

export const policyDestination = z.enum([
  'session',
  'localSettings',
  'projectSettings',
  'userSettings',
]);
export const policyMode = z.enum([
  'default',
  'auto',
  'acceptEdits',
  'dontAsk',
  'bypassPermissions',
  'plan',
]);
export const policyRule = z.strictObject({
  toolName: z
    .string()
    .trim()
    .min(1)
    .max(256)
    .regex(/^[\w.:/-]+$/),
  ruleContent: z.string().max(1024).optional(),
});
export const policyDirectory = z
  .string()
  .trim()
  .min(1)
  .max(4096)
  .refine((text) => !text.includes('\0'));
export const policySchema = z.strictObject({
  mode: policyMode.optional(),
  directories: z.array(policyDirectory).max(256),
  allow: z.array(policyRule).max(256),
  ask: z.array(policyRule).max(256),
  deny: z.array(policyRule).max(256),
});
export type HookPolicy = z.output<typeof policySchema>;
export const policyAuthor = z.strictObject({
  id: z.string(),
  name: z.string(),
  source: z.enum(['settings', 'user', 'project']),
  sourceId: z.string().optional(),
  destination: policyDestination,
  projectId: z.string().nullable(),
  directory: z.string().optional(),
  sessionId: z.string().optional(),
  updatedAt: z.number(),
});
export type PolicyAuthor = z.output<typeof policyAuthor>;
const selector = z.strictObject({ ruleId: z.string().min(1) });
export type HookAccessQuery = z.output<typeof selector>;
const target = selector.extend({
  revision: z.string(),
  record: z.string(),
});
export type HookRevokeRequest = z.output<typeof target>;
const access = z.object({
  revision: z.string(),
  entries: z.array(z.object({ record: z.string(), author: policyAuthor, policy: policySchema })),
});
export type HookAccess = z.output<typeof access>;
export const hookAccessProcedures = {
  hookAccess: { input: selector, output: access },
  revokeHookAccess: { input: target, output: access },
};
