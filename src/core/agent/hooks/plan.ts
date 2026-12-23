import { relative } from 'node:path';
import type { HookRule, HookSettings, HookEvent } from '../../protocol/hook-preferences';
import type { FileHook } from './config';
import { isPermission, type Handler } from './events';

export interface HookScope {
  projectId: string | null;
  cwd: string;
}

export function inScope(rule: HookRule, scope: HookScope) {
  if (rule.directory && relative(rule.directory, scope.cwd)) return false;
  switch (rule.scope) {
    case 'global':
      return true;
    case 'chat':
      return scope.projectId === null;
    case 'project':
      return scope.projectId === rule.projectId;
  }
}

export function planRules(
  scope: HookScope,
  settings: HookSettings | undefined,
  files: FileHook[],
  draft?: HookRule,
) {
  if (settings && !settings.enabled && !draft) return [];
  const configured: HookRule[] = [];
  let replaced = false;
  for (const rule of settings?.rules ?? []) {
    if (rule.id === draft?.id) {
      configured.push(draft);
      replaced = true;
    } else if ((rule.enabled || draft) && inScope(rule, scope)) {
      configured.push(rule);
    }
  }
  if (draft && !replaced) configured.push(draft);
  const rules: Handler[] = [
    ...configured.filter((rule) => rule.scope !== 'project'),
    ...files.filter((rule) => rule.origin === 'user'),
    ...configured.filter((rule) => rule.scope === 'project'),
    ...files.filter((rule) => rule.origin === 'project'),
  ];
  return rules;
}

export function receives(rule: Handler, event: HookEvent) {
  if (event === rule.event) return true;
  if (event !== 'PostToolUseFailure' || rule.event !== 'PostToolUse') return false;
  if (rule.format === 'claude') return false;
  return 'origin' in rule || rule.format === 'codex';
}

export function eventBudget(event: HookEvent, handlers: Handler[]) {
  if (event === 'SessionEnd') return 3000;
  return Math.max(15000, ...handlers.map((rule) => rule.timeout * 1000));
}

export function serialHandler(rule: Handler, event: HookEvent) {
  return !('origin' in rule) || isPermission(event);
}
