import { z } from 'zod';
import { hookEvents, hookFormats, hookRuleSchema, hookActions } from './hook-preferences';

export const hookSampleSchema = z.strictObject({
  rule: hookRuleSchema,
  target: z.string().trim().max(256),
  input: z.string().max(65536),
  response: z.string().max(65536),
  shell: z.enum(['bash', 'powershell', 'cmd']).optional(),
  output: z
    .strictObject({
      stdout: z.string().max(65536),
      stderr: z.string().max(65536),
      code: z.number().int().min(0).max(255),
    })
    .optional(),
});
export type HookSample = z.output<typeof hookSampleSchema>;

const match = z.object({
  matched: z.boolean(),
  approvable: z.boolean(),
  target: z.string(),
  reason: z.enum([
    'target',
    'condition',
    'exact',
    'alternate',
    'command',
    'path',
    'uncertain',
    'failure',
    'background',
  ]),
  command: z
    .object({
      matched: z.boolean(),
      entire: z.boolean(),
      ambiguous: z.boolean(),
      commands: z.number(),
      matchedCommands: z.number(),
    })
    .optional(),
});
const handler = z.object({
  name: z.string(),
  source: z.enum(['settings', 'user', 'project']),
  format: z.enum(hookFormats),
  action: z.enum(hookActions),
  draft: z.boolean(),
  condition: match,
  state: z.enum(['matched', 'disabled', 'skipped', 'unmatched', 'conditional']),
});
const preview = z.object({
  event: z.enum(hookEvents),
  cwd: z.string(),
  match,
  invocation: z
    .object({
      executable: z.string(),
      path: z.string(),
      kind: z.enum(['exec', 'bash', 'sh', 'powershell']),
      arguments: z.array(z.string()).optional(),
    })
    .optional(),
  stdin: z.string(),
  inputBytes: z.int(),
  budget: z.int(),
  rules: z.array(handler),
  verdict: z.string().optional(),
  diagnostics: z.array(z.string()),
});
export type HookPreview = z.output<typeof preview>;
export const hookInspectionProcedures = {
  previewHook: { input: hookSampleSchema, output: preview },
};
