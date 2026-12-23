import type { ToolOrigin, ToolFacts } from './tool-facts';
import type { JsonValue } from '@earendil-works/pi-ai';
import type { HookEvent, HookRule } from '../../protocol/hook-preferences';
import type { PermissionChanges } from './permission-updates';
import type { Replacement } from './replacement';
import type { FileHook } from './config';

export interface HookPayload {
  tool_name?: string;
  tool_origin?: ToolOrigin;
  tool_facts?: ToolFacts;
  mcp_server?: string;
  shell?: 'cmd' | 'bash' | 'powershell';
  tool_input?: Record<string, unknown>;
  tool_use_id?: string;
  parent_tool_use_id?: string;
  tool_response?: unknown;
  tool_structured_response?: unknown;
  tool_duration_ms?: number;
  is_error?: boolean;
  permission_suggestions?: unknown[];
  permission_request?: object;
  prompt?: string;
  prompt_id?: string;
  source?: string;
  reason?: string;
  trigger?: string;
  custom_instructions?: string;
  error?: string;
  last_assistant_message?: string;
  stop_hook_active?: boolean;
  summary?: string;
  compact_summary?: string;
  status?: string;
  agent_type?: string;
  agent_id?: string;
  duration_ms?: number;
}

export interface HookMetadata {
  shell?: 'cmd' | 'bash' | 'powershell';
  transcript_path?: string | null;
  model?: string;
  permission_mode?: string;
  effort?: { level: string };
  parent_turn_id?: string;
  parent_prompt_id?: string;
  parent_transcript_path?: string | null;
  agent_transcript_path?: string | null;
  agent_id?: string;
  agent_type?: string;
}

export interface HookInput extends HookPayload, HookMetadata {
  session_id: string;
  parent_session_id: string | null;
  project_id: string | null;
  cwd: string;
  turn_id?: string;
  turn?: import('./turn-context').TurnSnapshot;
  last_turn?: import('./turn-context').TurnSnapshot['previous'];
  hook_event_name: HookEvent;
}
export type Handler = HookRule | FileHook;

export function hookTarget(event: HookEvent, data: HookPayload) {
  return data.tool_name ?? data.trigger ?? data.source ?? data.agent_type ?? data.status ?? event;
}

export function alternateTargets(event: HookEvent, data: HookPayload) {
  const aliases: string[] = [event];
  if (data.tool_origin) {
    aliases.push(data.tool_origin.kind, data.tool_origin.invocation);
    if (data.tool_origin.parent) aliases.push(data.tool_origin.parent + '/' + data.tool_name);
  }
  if (data.tool_facts?.status) aliases.push(data.tool_facts.status);
  if (data.tool_facts?.error_code) aliases.push(data.tool_facts.error_code);
  if (data.trigger === 'threshold' || data.trigger === 'overflow') aliases.push('auto');
  if (data.reason) aliases.push(data.reason);
  if (data.agent_type && (event === 'SubagentStart' || event === 'SubagentStop'))
    aliases.push(data.agent_type);

  return aliases;
}

export function hookSubject(data: HookPayload, target: string) {
  const args = data.tool_input;
  const subject =
    args?.command ??
    args?.path ??
    args?.file_path ??
    args?.url ??
    args?.query ??
    args?.subagent_type ??
    args?.pattern ??
    args?.prompt ??
    data.prompt ??
    data.error ??
    data.last_assistant_message ??
    data.summary ??
    args ??
    target;
  return typeof subject === 'string' ? subject : JSON.stringify(subject);
}

export interface HookDecision {
  halt?: boolean;
  block?: string;
  ask?: string;
  defer?: string;
  allow?: boolean;
  authorization?: { owner: string; generation: number; runId?: string };
  permissionChanges?: PermissionChanges[];
  context?: string;
  input?: Record<string, JsonValue>;
  result?: Replacement;
  notice?: string;
  followUp?: string;
  suppressOutput?: boolean;
}

export function isStop(event: HookEvent) {
  return event === 'Stop' || event === 'SubagentStop';
}

export function isToolResult(event: HookEvent) {
  return event === 'PostToolUse' || event === 'PostToolUseFailure';
}

export function isPermission(event: HookEvent) {
  return event === 'PermissionRequest' || event === 'PreToolUse';
}

export function isFinalEvent(event: HookEvent) {
  return event === 'SessionEnd' || event === 'TurnFailed' || event === 'TurnCancelled';
}

export function combine(...parts: (string | undefined)[]) {
  return parts.filter(Boolean).join('\n') || undefined;
}
