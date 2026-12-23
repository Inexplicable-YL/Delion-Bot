import { hookIssue, type HookSource } from './hook-diagnostics';
import { z } from 'zod';
import {
  type HookEvent,
  hookFormats,
  hookEvents,
  hookRuleSchema,
  type HookRule,
} from './hook-preferences';
import { targetMatches, validHookMatcher } from './hook-matching';

const handlerSchema = z.strictObject({
  type: z.literal('command'),
  name: z.string().trim().min(1).max(100).optional(),
  enabled: z.boolean().default(true),
  command: z.string().trim().min(1),
  commandWindows: z.string().trim().min(1).optional(),
  command_windows: z.string().trim().min(1).optional(),
  shell: z.enum(['bash', 'powershell', 'native']).optional(),
  args: z.array(z.string()).optional(),
  timeout: z.number().default(5),
  condition: z.string().trim().optional(),
  if: z.string().trim().optional(),
  async: z.literal(false).optional(),
  asyncRewake: z.literal(false).optional(),
  format: z.enum(hookFormats).optional(),
  additional_context_limit: z.number().optional(),
  additionalContextLimit: z.number().optional(),
  onError: z.enum(['skip', 'block']).default('skip'),
  allowApproval: z.boolean().optional(),
});
const groupSchema = z.strictObject({
  matcher: z.string().trim().max(256).default(''),
  hooks: z.array(z.unknown()),
});
const documentSchema = z.strictObject({
  enabled: z.boolean().default(true),
  description: z.string().optional(),
  format: z.enum(hookFormats).optional(),
  hooks: z.record(z.string(), z.unknown()),
});
export interface FileEntryIndex {
  event: HookEvent;
  group: number;
  handler: number;
}
export interface HookProblem {
  position: FileEntryIndex;
  diagnostic: string;
  handler: string;
  matcher: string;
}
export interface HookDocument {
  problems: HookProblem[];
  positions: FileEntryIndex[];
  enabled: boolean;
  rules: HookRule[];
  diagnostics: string[];
}

export function parseHookDocument(
  value: unknown,
  windows: boolean,
  source?: HookSource,
): HookDocument {
  const document = documentSchema.parse(value);
  const rules: HookRule[] = [];
  const positions: FileEntryIndex[] = [];
  const diagnostics: string[] = [];
  const problems: HookProblem[] = [];
  let count = 0;
  for (const [key, groups] of Object.entries(document.hooks)) {
    const event = hookEvents.find((name) => name === key);
    if (!event || !Array.isArray(groups)) {
      diagnostics.push(
        hookIssue(event ? 'HOOK_INVALID_GROUPS' : 'HOOK_EVENT_UNSUPPORTED', ['hooks', key], source),
      );
      continue;
    }
    for (const [groupIndex, raw] of groups.entries()) {
      const group = groupSchema.safeParse(raw);
      const location = ['hooks', event, groupIndex];
      if (!group.success) {
        diagnostics.push(hookIssue('HOOK_INVALID_GROUP', location, source, group.error));
        continue;
      }
      const { matcher: target, hooks } = group.data;
      const matcher =
        /[\^$()[\]\\+{}]|\.\*/.test(target) && !target.startsWith('/')
          ? '/' + target + '/'
          : target;
      if (!validHookMatcher(matcher)) {
        diagnostics.push(hookIssue('HOOK_MATCHER', [...location, 'matcher'], source));
        continue;
      }
      for (const [index, item] of hooks.entries()) {
        const path = [...location, 'hooks', index];
        const reject = (code: string, error?: z.ZodError, field?: string) => {
          const diagnostic = hookIssue(code, field ? [...path, field] : path, source, error);
          diagnostics.push(diagnostic);
          problems.push({
            position: { event, group: groupIndex, handler: index },
            diagnostic,
            handler: JSON.stringify(item, null, 2),
            matcher: target,
          });
        };
        if (++count > 128)
          return {
            enabled: document.enabled,
            rules,
            positions,
            problems,
            diagnostics: [...diagnostics, hookIssue('HOOK_HANDLER_LIMIT', path, source)],
          };
        const parsed = handlerSchema.safeParse(item);
        if (!parsed.success) {
          reject('HOOK_INVALID_COMMAND', parsed.error);
          continue;
        }
        const handler = parsed.data;
        if (handler.commandWindows !== undefined && handler.command_windows !== undefined) {
          reject('HOOK_CONFLICTING_FIELDS', undefined, 'command_windows');
          continue;
        }
        if (
          handler.additionalContextLimit !== undefined &&
          handler.additional_context_limit !== undefined
        ) {
          reject('HOOK_CONFLICTING_FIELDS', undefined, 'additional_context_limit');
          continue;
        }
        if (handler.args !== undefined && handler.shell !== undefined) {
          reject('HOOK_CONFLICTING_FIELDS', undefined, 'shell');
          continue;
        }
        if (handler.allowApproval && event !== 'PreToolUse' && event !== 'PermissionRequest') {
          reject('HOOK_APPROVAL_UNAVAILABLE', undefined, 'allowApproval');
          continue;
        }
        if (handler.condition !== undefined && handler.if !== undefined) {
          reject('HOOK_CONDITION', undefined, 'if');
          continue;
        }
        const filter = handler.condition ?? handler.if;
        const condition = filter?.match(/^([\w.:/-]+)\(([^()\r\n]*)\)$/);
        if (
          filter !== undefined &&
          (!condition ||
            !['PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest'].includes(
              event,
            ) ||
            !targetMatches(matcher, condition[1]!))
        ) {
          reject('HOOK_CONDITION', undefined, handler.if === undefined ? 'condition' : 'if');
          continue;
        }
        const rule = hookRuleSchema.safeParse({
          id: crypto.randomUUID(),
          enabled: handler.enabled,
          event,
          action: 'command',
          scope: 'global',
          directory: '',
          name: handler.name ?? event + ' ' + count,
          matcher: condition?.[1] ?? matcher,
          condition: condition?.[2] ?? '',
          shell: handler.args ? 'exec' : (handler.shell ?? 'native'),
          args: handler.args ?? [],
          timeout: handler.timeout,
          onError: handler.onError,
          additionalContextLimit:
            handler.additionalContextLimit ?? handler.additional_context_limit,
          format: handler.format ?? document.format,
          allowApproval: handler.allowApproval,
          value: windows
            ? (handler.commandWindows ?? handler.command_windows ?? handler.command)
            : handler.command,
        });
        if (rule.success) {
          positions.push({ event, group: groupIndex, handler: index });
          rules.push(rule.data);
        } else reject('HOOK_INVALID_RULE', rule.error);
      }
    }
  }
  return { enabled: document.enabled, rules, diagnostics, positions, problems };
}
