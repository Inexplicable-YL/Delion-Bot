import { z } from 'zod';
import {
  hookEvents,
  hookSettingsSchema,
  type HookRule,
  type HookSettings,
  type HookFormat,
  type HookEvent,
} from './hook-preferences';
import { HookSource, hookIssue } from './hook-diagnostics';
import { parseHookDocument } from './hook-document';

export interface ImportTarget {
  scope: HookRule['scope'];
  projectId?: string;
}
export interface HookImportOptions {
  windows: boolean;
  format?: HookFormat;
  target?: ImportTarget | 'original';
  existing?: readonly HookRule[];
  fileRules?: readonly HookRule[];
}
export interface ImportCandidate {
  rule: HookRule;
  duplicate: boolean;
  approval: boolean;
}
export interface HookImportPlan {
  candidates: ImportCandidate[];
  diagnostics: string[];
  remaining: number;
}

const embedded = z.object({ hooks: z.record(z.string(), z.unknown()) });
const supportedRootFields = new Set(['enabled', 'description', 'format', 'hooks']);
function selectDocument(raw: unknown, format: HookFormat | undefined) {
  if (!format) return raw;
  const settings = embedded.parse(raw);
  const root = raw as Record<string, unknown>;
  const direct = Object.keys(root).every((key) => supportedRootFields.has(key));
  if (!direct) return { hooks: settings.hooks, format };
  return { ...root, format: root.format ?? format };
}

function candidateIdentity(rule: HookRule) {
  return JSON.stringify([
    rule.event,
    rule.scope,
    rule.projectId,
    rule.directory,
    rule.matcher,
    rule.condition,
    rule.action,
    rule.value,
    rule.format ?? 'native',
    rule.action === 'command' ? rule.shell : undefined,
    rule.shell === 'exec' ? rule.args : undefined,
    rule.action === 'command' ? rule.timeout : undefined,
    rule.onError,
    rule.allowApproval ?? false,
    rule.additionalContextLimit,
  ]);
}

function scoped(rule: HookRule, target: ImportTarget | undefined) {
  const result = { ...rule, id: crypto.randomUUID(), enabled: false };
  if (!target) return result;
  result.scope = target.scope;
  if (target.scope === 'project') {
    if (!target.projectId) throw new Error('HOOK_PROJECT_UNAVAILABLE');
    result.projectId = target.projectId;
  } else delete result.projectId;
  return result;
}

export function planHookImport(text: string, options: HookImportOptions): HookImportPlan {
  const source = new HookSource(text);
  const native = hookSettingsSchema.safeParse(source.value);
  const existing = options.existing ?? [];
  let parsed: HookRule[];
  let diagnostics: string[] = [];
  if (native.success) {
    parsed = native.data.rules;
  } else {
    try {
      const document = selectDocument(source.value, options.format);
      const grouped = parseHookDocument(document, options.windows, source);
      if (options.target === 'original') throw new Error('HOOK_SCOPE_REQUIRED');
      parsed = grouped.rules;
      diagnostics = grouped.diagnostics;
    } catch (error) {
      if (!(error instanceof z.ZodError)) throw error;
      const raw = source.value;
      const cause = raw && typeof raw === 'object' && 'rules' in raw ? native.error : error;
      throw new Error(hookIssue('HOOK_INVALID_DOCUMENT', [], source, cause));
    }
  }
  const seen = new Set([...existing, ...(options.fileRules ?? [])].map(candidateIdentity));
  const candidates = parsed.map((input) => {
    const rule = scoped(input, options.target === 'original' ? undefined : options.target);
    const key = candidateIdentity(rule);
    const duplicate = seen.has(key);
    seen.add(key);
    return { rule, duplicate, approval: rule.allowApproval === true };
  });
  return { candidates, diagnostics, remaining: Math.max(0, 128 - existing.length) };
}

export function importedRules(plan: HookImportPlan, includeDuplicates: boolean) {
  if (plan.diagnostics.length) throw new Error(plan.diagnostics.join('\n'));
  const rules = plan.candidates
    .filter((item) => includeDuplicates || !item.duplicate)
    .map((item) => item.rule);
  if (rules.length > plan.remaining) throw new Error('HOOK_HANDLER_LIMIT');
  return rules;
}

interface Group {
  matcher?: string;
  hooks: Record<string, unknown>[];
}

function serializeCommand(rule: HookRule) {
  const handler: Record<string, unknown> = {
    type: 'command',
    name: rule.name,
    command: rule.value,
    enabled: false,
    timeout: rule.timeout,
    ...(rule.shell === 'exec'
      ? { args: rule.args }
      : rule.shell !== 'native'
        ? { shell: rule.shell }
        : {}),
    ...(rule.format && { format: rule.format }),
    ...(rule.additionalContextLimit !== undefined && {
      additionalContextLimit: rule.additionalContextLimit,
    }),
    ...(rule.onError === 'block' && { onError: 'block' }),
    ...(rule.allowApproval && { allowApproval: true }),
  };
  if (rule.condition) {
    if (
      !['PreToolUse', 'PermissionRequest', 'PostToolUse', 'PostToolUseFailure'].includes(rule.event)
    )
      return;
    if (!/^[\w.:-]+$/.test(rule.matcher) || /[()\r\n]/.test(rule.condition)) return;
    handler.if = rule.matcher + '(' + rule.condition + ')';
  }
  return handler;
}

function transferable(rule: HookRule) {
  if (rule.action !== 'command' || rule.directory) return;
  const command = serializeCommand(rule);
  if (!command) return;
  const matcher = rule.matcher;
  const group = { ...(matcher && { matcher }), hooks: [command] };
  const document = { hooks: { [rule.event]: [group] } };
  const parsed = parseHookDocument(document, false);
  const restored = parsed.rules[0];
  if (!restored || parsed.diagnostics.length) return;
  const normalized = { ...restored, scope: rule.scope, projectId: rule.projectId };
  if (candidateIdentity(normalized) !== candidateIdentity(rule)) return;
  return command;
}

export function scopedHookSettings(
  settings: HookSettings,
  target: ImportTarget,
  fileRules: readonly HookRule[],
): HookSettings {
  const rules = settings.rules.filter(
    (rule) =>
      rule.scope === target.scope && (!target.projectId || rule.projectId === target.projectId),
  );
  return { enabled: settings.enabled, rules: [...rules, ...fileRules] };
}

export function exportHookCommands(settings: HookSettings, target: ImportTarget) {
  const hooks: Partial<Record<HookEvent, Group[]>> = {};
  const excluded: string[] = [];
  let count = 0;
  for (const event of hookEvents) {
    const groups: Group[] = [];
    for (const rule of settings.rules) {
      if (
        rule.scope !== target.scope ||
        rule.projectId !== target.projectId ||
        rule.event !== event
      )
        continue;
      const handler = transferable(rule);
      if (!handler) {
        excluded.push(rule.name);
        continue;
      }
      const previous = groups.at(-1);
      if (previous && (previous.matcher ?? '') === rule.matcher) previous.hooks.push(handler);
      else groups.push({ ...(rule.matcher && { matcher: rule.matcher }), hooks: [handler] });
      count++;
    }
    if (groups.length) hooks[event] = groups;
  }
  return { text: JSON.stringify({ hooks }, null, 2), count, excluded };
}
