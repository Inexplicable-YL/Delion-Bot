import { z } from 'zod';
import { hookEvents, hookFormats } from './hook-preferences';

const identity = z.string().min(1);
const scope = identity.nullable();
const revision = z.string().min(1);
const handler = z.string().max(262144);
const definition = z.strictObject({
  event: z.enum(hookEvents),
  matcher: z.string().trim().max(256),
  handler,
});

export const hookEditSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('repair'),
    id: identity,
    handler: z.string().max(262144).nullable(),
  }),
  z.strictObject({ type: z.literal('create'), definition }),
  z.strictObject({ type: z.literal('update'), id: identity, definition }),
  z.strictObject({ type: z.literal('delete'), id: identity }),
  z.strictObject({
    type: z.literal('move'),
    id: identity,
    direction: z.union([z.literal(-1), z.literal(1)]),
  }),
  z.strictObject({ type: z.literal('setEnabled'), id: identity, enabled: z.boolean() }),
  z.strictObject({ type: z.literal('setScopeEnabled'), enabled: z.boolean() }),
]);

export type HookEdit = z.output<typeof hookEditSchema>;
export type HookFileDefinition = z.output<typeof definition>;

export const hookConfigSchema = z.object({
  path: z.string(),
  revision,
  text: z.string(),
  exists: z.boolean(),
  enabled: z.boolean(),
  allowedByFile: z.boolean(),
  problems: z.array(
    z.object({
      id: identity,
      diagnostic: z.string(),
      handler: z.string(),
      matcher: z.string(),
      event: z.enum(hookEvents),
    }),
  ),
  diagnostics: z.array(z.string()),
  entries: z.array(
    z.object({
      id: identity,
      name: z.string(),
      event: z.enum(hookEvents),
      matcher: z.string(),
      condition: z.string(),
      command: z.string(),
      args: z.array(z.string()),
      shell: z.string(),
      enabled: z.boolean(),
      allowApproval: z.boolean(),
      trusted: z.boolean(),
      format: z.enum(hookFormats),
      definition,
    }),
  ),
});
const change = z.strictObject({ projectId: scope, revision });
const effect = z.enum(['active', 'disabled', 'untrusted', 'paused']);
const ruleView = z.object({
  id: identity,
  name: z.string(),
  event: z.enum(hookEvents),
  matcher: z.string(),
  condition: z.string(),
  command: z.string(),
  args: z.array(z.string()),
  shell: z.string(),
  format: z.enum(hookFormats),
  timeout: z.int(),
  onError: z.enum(['skip', 'block']),
  contextLimit: z.int().optional(),
  approval: z.boolean(),
  state: effect,
  order: z.int().nonnegative(),
});
const changeEntry = z.object({
  kind: z.enum(['added', 'removed', 'modified', 'moved', 'state']),
  before: ruleView.optional(),
  after: ruleView.optional(),
  fields: z.array(z.string()),
});
export type HookChangeEntry = z.output<typeof changeEntry>;
export type HookRuleView = z.output<typeof ruleView>;
const proposal = change.extend({ base: handler, text: handler });
export type HookDraft = z.output<typeof proposal>;
const impact = z.object({
  active: z.int(),
  disabled: z.int(),
  untrusted: z.int(),
  paused: z.int(),
  approval: z.int(),
});
const review = z.object({
  revision,
  text: handler,
  conflicts: z.array(z.string()),
  rebased: z.boolean(),
  changes: z.array(changeEntry),
  diagnostics: z.array(z.string()),
  before: impact,
  after: impact,
});
export type HookConfigReview = z.output<typeof review>;
const versionEntry = z.object({
  id: identity,
  at: z.int(),
  bytes: z.int(),
  rules: z.int(),
  invalid: z.int(),
  events: z.array(z.enum(hookEvents)),
  approval: z.int(),
  enabled: z.boolean(),
});
export type HookVersionEntry = z.output<typeof versionEntry>;
const history = z.object({ revision, entries: z.array(versionEntry) });
export type HookVersionList = z.output<typeof history>;
const historicalVersion = change.extend({ id: identity });
export type HookVersionRequest = z.output<typeof historicalVersion>;
export const hookFileProcedures = {
  hookVersions: { input: scope, output: history },
  hookVersion: { input: historicalVersion, output: handler },
  clearHookVersions: { input: change, output: history },
  reviewHookConfig: { input: proposal, output: review },
  hookConfig: { input: scope, output: hookConfigSchema },
  updateHookConfig: {
    input: z.union([
      change.extend({ text: handler }),
      change.extend({ trust: z.strictObject({ id: identity, enabled: z.boolean() }) }),
      change.extend({ edit: hookEditSchema }),
    ]),
    output: hookConfigSchema,
  },
};
