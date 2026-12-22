import { z } from 'zod';

export const hookEvents = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PermissionRequest',
  'PostToolUse',
  'PostToolUseFailure',
  'SubagentStart',
  'SubagentStop',
  'PreCompact',
  'PostCompact',
  'CompactFailed',
  'Stop',
  'TurnFailed',
  'TurnCancelled',
  'SessionEnd',
] as const;
export type HookEvent = (typeof hookEvents)[number];

export const hookActions = ['command', 'notice', 'context', 'block', 'ask'] as const;
export type HookAction = (typeof hookActions)[number];

export function availableHookActions(event: HookEvent): HookAction[] {
  const actions: HookAction[] = ['notice', 'command'];
  if (
    [
      'SessionStart',
      'UserPromptSubmit',
      'SubagentStart',
      'PreToolUse',
      'PostToolUse',
      'PostToolUseFailure',
      'PostCompact',
    ].includes(event)
  )
    actions.push('context');
  if (
    ['UserPromptSubmit', 'SubagentStart', 'PreToolUse', 'PermissionRequest', 'PreCompact'].includes(
      event,
    )
  )
    actions.push('block');
  if (event === 'PreToolUse') actions.push('ask');
  return actions;
}

export const hookScopes = ['global', 'chat', 'project'] as const;

export const hookRuleSchema = z
  .strictObject({
    id: z.uuid(),
    enabled: z.boolean(),
    name: z.string().trim().min(1).max(100),
    event: z.enum(hookEvents),
    scope: z.enum(hookScopes).default('global'),
    projectId: z.string().trim().min(1).optional(),
    directory: z
      .string()
      .trim()
      .max(4096)
      .refine((value) => !value || /^(?:[A-Za-z]:[\\/]|\/|\\\\)/.test(value)),
    matcher: z.string().trim().max(256),
    condition: z.string().trim().max(1024),
    action: z.enum(hookActions),
    value: z.string().trim().min(1).max(8192),
    shell: z.enum(['native', 'bash', 'powershell', 'exec']),
    args: z.array(z.string().max(8192)).max(64),
    timeout: z.number().int().min(1).max(120),
    onError: z.enum(['skip', 'block']),
  })
  .refine((rule) => (rule.scope === 'project') === (rule.projectId !== undefined))
  .refine((rule) => availableHookActions(rule.event).includes(rule.action));
export type HookRule = z.output<typeof hookRuleSchema>;

export const hookSettingsSchema = z.strictObject({
  enabled: z.boolean(),
  rules: z
    .array(hookRuleSchema)
    .max(128)
    .refine((rules) => new Set(rules.map((rule) => rule.id)).size === rules.length),
});
export type HookSettings = z.output<typeof hookSettingsSchema>;

export const hookRunSchema = z.object({
  name: z.string(),
  event: z.enum(hookEvents),
  sessionId: z.string(),
  at: z.number(),
  duration: z.number(),
  status: z.enum(['ok', 'blocked', 'ask', 'error', 'timeout', 'cancelled']),
  message: z.string(),
});
export type HookRun = z.output<typeof hookRunSchema>;

function wildcard(pattern: string, value: string) {
  if (!pattern) return true;
  const parts = pattern.toLowerCase().split('*');
  const candidate = value.toLowerCase();
  if (parts.length === 1) return candidate === parts[0];
  const prefix = parts.shift()!;
  const suffix = parts.pop()!;
  if (!candidate.startsWith(prefix) || !candidate.endsWith(suffix)) return false;
  let offset = prefix.length;
  for (const part of parts) {
    const found = candidate.indexOf(part, offset);
    if (found < 0) return false;
    offset = found + part.length;
  }
  return offset <= candidate.length - suffix.length;
}

export function matchesHook(rule: HookRule, target: string, input: string) {
  return (
    (!rule.matcher ||
      rule.matcher
        .split('|')
        .some((pattern) => pattern.trim() && wildcard(pattern.trim(), target))) &&
    wildcard(rule.condition, input)
  );
}
