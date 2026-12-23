import { relative, isAbsolute, sep } from 'node:path';
import { targetMatches, wildcard } from '../../protocol/hook-matching';
import type { HookRule } from '../../protocol/hook-preferences';
import {
  alternateTargets,
  hookSubject,
  hookTarget,
  type HookInput,
  type HookPayload,
} from './events';
import { hookPath, projectTool } from './tool-input';
import { inspectCommand, type CommandEvidence } from './command-condition';

type Condition = { matcher: string; condition: string };
type MatchReason =
  | 'target'
  | 'condition'
  | 'exact'
  | 'alternate'
  | 'command'
  | 'path'
  | 'uncertain'
  | 'failure'
  | 'background';
export interface MatchEvidence {
  matched: boolean;
  approvable: boolean;
  target: string;
  reason: MatchReason;
  command?: CommandEvidence;
}

function pathCandidates(value: string, cwd: string) {
  const path = hookPath(value, cwd);
  const local = relative(cwd, path);
  const candidates = [path];
  if (!value.split(/[\\/]/).includes('..')) candidates.push(value);
  if (local !== '..' && !local.startsWith('..' + sep) && !isAbsolute(local)) {
    candidates.push(local, '.' + sep + local);
  }
  return new Set(candidates.map((name) => name.replaceAll('\\', '/')));
}

function matchesPath(pattern: string, subject: string, cwd: string) {
  const candidates = pathCandidates(subject, cwd);
  const normalized = pattern.replaceAll('\\', '/');
  const prefix = normalized.startsWith('**/') ? normalized.slice(3) : undefined;
  for (const name of candidates) {
    if (wildcard(normalized, name) || (prefix && wildcard(prefix, name))) return true;
  }
  return false;
}

function mcpAliases(data: HookPayload) {
  const name = data.tool_name;
  if (!name || !data.mcp_server) return [];
  const server = data.mcp_server.replace(/ \([^()]+\)$/, '').replace(/[^a-z0-9]/gi, '_');
  const prefix = 'mcp_' + server + '_';
  if (!name.startsWith(prefix)) return [];
  const tool = name.slice(prefix.length);
  return ['mcp__' + server + '__' + tool, server + '.' + tool];
}

function shellOf(input: HookPayload) {
  if (input.permission_request && input.shell) return input.shell;
  if (input.tool_name === 'powershell') return 'powershell';
  if (input.tool_name === 'bash') return 'bash';
  return input.shell ?? (process.platform === 'win32' ? 'cmd' : 'bash');
}

function commandEvidence(input: HookPayload, target: string, condition: string) {
  const command = input.tool_input?.command;
  if (typeof command !== 'string' || !/^(?:command|bash|powershell|exec_command)$/i.test(target))
    return;
  return inspectCommand(condition, command, shellOf(input));
}

export function evaluateCondition(
  rule: Condition,
  input: HookPayload,
  target: string,
  cwd: string,
  aliases: string[] = [],
): MatchEvidence {
  const names = [target, ...aliases, ...mcpAliases(input)];
  const selected = names.find((name) => targetMatches(rule.matcher, name));
  if (!selected) return { matched: false, approvable: false, target, reason: 'target' };
  const condition = rule.condition;
  if (!condition) {
    const command = commandEvidence(input, target, '*');
    return {
      matched: true,
      approvable: command?.entire ?? true,
      target: selected,
      reason: selected === target ? 'exact' : 'alternate',
      ...(command && { command }),
    };
  }
  const subject = hookSubject(input, target);
  const command = commandEvidence(input, target, condition);
  if (command) {
    if (command.matched || command.ambiguous) {
      return {
        matched: true,
        approvable: command.entire,
        target: selected,
        reason: command.matched ? 'command' : 'uncertain',
        command,
      };
    }
    if (input.error && wildcard(condition, input.error))
      return { matched: true, approvable: false, target: selected, reason: 'failure', command };
    return { matched: false, approvable: false, target: selected, reason: 'condition', command };
  }
  const path = input.tool_input?.file_path ?? input.tool_input?.path;
  if (typeof path === 'string' && path) {
    const canonical = matchesPath(condition, path, cwd);
    if (canonical || wildcard(condition, path))
      return { matched: true, approvable: canonical, target: selected, reason: 'path' };
  }
  if (wildcard(condition, subject)) {
    return { matched: true, approvable: true, target: selected, reason: 'exact' };
  }
  if (input.error && wildcard(condition, input.error))
    return { matched: true, approvable: false, target: selected, reason: 'failure' };
  return { matched: false, approvable: false, target: selected, reason: 'condition' };
}

export function matchHandler(rule: HookRule, original: HookInput) {
  const projected =
    rule.format && rule.format !== 'native' && original.tool_name && original.tool_input
      ? projectTool(
          original.tool_name,
          original.tool_input,
          rule.format,
          original.cwd,
          original.shell,
        )
      : undefined;
  const event = projected
    ? { ...original, tool_name: projected.name, tool_input: projected.input }
    : original;
  const target = hookTarget(event.hook_event_name, event);
  if (
    rule.format === 'codex' &&
    rule.event === 'PostToolUse' &&
    original.tool_name === 'command' &&
    (original.tool_facts?.status === 'background' || original.tool_input?.background === true) &&
    !original.is_error
  ) {
    return {
      matched: false,
      approvable: false,
      target,
      reason: 'background',
    } satisfies MatchEvidence;
  }
  return evaluateCondition(rule, event, target, event.cwd, [
    ...alternateTargets(event.hook_event_name, event),
    hookTarget(original.hook_event_name, original),
    ...(event.tool_name ? [] : original.source ? [original.source] : []),
  ]);
}
