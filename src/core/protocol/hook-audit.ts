import { z } from 'zod';
import { hookEvents, hookActions, hookFormats, hookRunSchema } from './hook-preferences';

export const outcomes = [
  'notice',
  'context',
  'followUp',
  'input',
  'result',
  'ask',
  'defer',
  'block',
  'allow',
  'halt',
  'permissionChanges',
] as const;
export const permissionOutcomes = [
  'granted',
  'rejected',
  'review',
  'cancelled',
  'rewritten',
  'superseded',
  'protected',
  'revoked',
  'unavailable',
  'unchanged',
] as const;
const permissionEffect = z.object({
  outcome: z.enum(permissionOutcomes),
  source: z.enum(['preflight', 'request', 'policy', 'host']),
  kind: z.enum(['command', 'file', 'tool']),
  relatedRun: z.string().optional(),
  updated: z.int().nonnegative(),
});
export type HookPermissionEffect = z.output<typeof permissionEffect>;
export const hookTraceSchema = z.object({
  id: z.uuid(),
  eventId: z.uuid(),
  parentSessionId: z.string().nullable(),
  projectId: z.string().nullable(),
  promptId: z.string().optional(),
  parentToolUseId: z.string().optional(),
  action: z.enum(hookActions),
  format: z.enum(hookFormats),
  source: z.enum(['user', 'project', 'settings']),
  scope: z.enum(['global', 'chat', 'project']),
  stage: z.enum(['prepare', 'queue', 'execute', 'parse', 'validate', 'project', 'complete']),
  cause: z.string().optional(),
  queueMs: z.int().nonnegative().optional(),
  executionMs: z.int().nonnegative().optional(),
  sourceBytes: z.int().nonnegative().optional(),
  omittedBytes: z.int().nonnegative().optional(),
  inputBytes: z.int().nonnegative().optional(),
  stdoutBytes: z.int().nonnegative().optional(),
  stderrBytes: z.int().nonnegative().optional(),
  deadlineMs: z.int().nonnegative(),
  match: z.string(),
  approvable: z.boolean(),
  effects: z.array(z.enum(outcomes)),
  truncated: z.boolean(),
  suppressed: z.boolean(),
  permission: permissionEffect.optional(),
  processKilled: z.boolean().optional(),
  termination: z.string().optional(),
  decisionChanged: z.boolean().optional(),
  commandCount: z.int().optional(),
  matchedCommands: z.int().optional(),
  ambiguous: z.boolean().optional(),
  inputChanged: z.array(z.string()).optional(),
  originKind: z.string().optional(),
  invocation: z.string().optional(),
  depth: z.int().optional(),
  ordinal: z.int().optional(),
  sessionSource: z.string().optional(),
});
export type HookTrace = z.output<typeof hookTraceSchema>;
export const auditEntry = hookRunSchema.extend({ trace: hookTraceSchema.optional() });
export type AuditEntry = z.output<typeof auditEntry>;
const filter = z.strictObject({
  event: z.enum(hookEvents).optional(),
  sessionId: z.string().optional(),
  ruleId: z.string().optional(),
  eventId: z.string().optional(),
  permission: z.enum(permissionOutcomes).optional(),
  stage: hookTraceSchema.shape.stage.optional(),
  effect: z.enum(outcomes).optional(),
  format: z.enum(hookFormats).optional(),
  truncated: z.boolean().optional(),
  turnId: z.string().optional(),
  toolUseId: z.string().optional(),
  projectId: z.string().nullable().optional(),
  source: z.enum(['user', 'project', 'settings']).optional(),
  status: hookRunSchema.shape.status.optional(),
  search: z.string().trim().max(256).optional(),
});
const request = filter.extend({
  cursor: z.string().optional(),
  limit: z.number().int().min(1).max(100).optional(),
});
export type HookAuditRequest = z.output<typeof request>;
const summary = z.object({
  total: z.int(),
  blocked: z.int(),
  errors: z.int(),
  cancelled: z.int(),
  approvals: z.int(),
  suggestions: z.int(),
  protected: z.int(),
  superseded: z.int(),
  processesKilled: z.int(),
  truncated: z.int(),
  inputBytes: z.int(),
  outputBytes: z.int(),
  rewrites: z.int(),
  elapsed: z.int(),
  longest: z.int(),
});
export const auditResult = z.object({
  runs: z.array(auditEntry),
  cursor: z.string().optional(),
  summary,
});
export type HookAuditResult = z.output<typeof auditResult>;
export const hookAuditProcedures = {
  hookAudit: { input: request, output: auditResult },
};
