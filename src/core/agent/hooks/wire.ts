import type { HookRule, HookFormat } from '../../protocol/hook-preferences';
import type { HookDecision, HookInput } from './events';
import type { HookTranscripts } from './transcript';
import { permissionSuggestions } from './permission-pattern';
import { projectTool } from './tool-input';
import { claudeResponse, codexResponse } from './tool-response';

function permissionMode(mode: string | undefined, format: HookFormat) {
  switch (mode) {
    case 'plan':
      return 'plan';
    case 'full':
      return 'bypassPermissions';
    case 'auto-approval':
      return format === 'claude' ? 'auto' : 'default';
    default:
      return 'default';
  }
}

function startSource(source: string | undefined, format: HookFormat) {
  if (source === 'fork' && format === 'codex') return 'resume';
  return source ?? 'startup';
}

function endReason(reason: string | undefined, format: HookFormat) {
  if (format === 'codex') return 'other';
  if (reason === 'clear') return 'clear';
  if (reason === 'shutdown') return 'logout';
  return 'other';
}

function shared(
  input: HookInput,
  format: HookFormat,
  paths: { current: string | null; parent?: string | null },
) {
  const child =
    input.hook_event_name === 'SubagentStart' || input.hook_event_name === 'SubagentStop';
  const parent = child && !!input.parent_session_id;
  const sessionId = parent ? input.parent_session_id : input.session_id;
  const turnId = parent ? input.parent_turn_id : input.turn_id;
  const path = parent ? paths.parent : paths.current;
  return {
    hook_event_name: input.hook_event_name,
    session_id: sessionId,
    transcript_path: path ?? null,
    cwd: input.cwd,
    permission_mode: permissionMode(input.permission_mode, format),
    ...(format === 'codex'
      ? { turn_id: turnId }
      : { prompt_id: parent ? input.parent_prompt_id : input.prompt_id }),
    ...(input.model && { model: input.model }),
    ...(input.agent_id && { agent_id: input.agent_id, agent_type: input.agent_type }),
  };
}

function payload(input: HookInput, format: HookFormat, transcript: string | null) {
  const tool = {
    tool_name: input.tool_name,
    tool_input: input.tool_input,
    tool_use_id: input.tool_use_id,
  };
  const approval = format === 'claude';
  const trigger = input.trigger === 'manual' ? 'manual' : 'auto';
  switch (input.hook_event_name) {
    case 'SessionStart':
      return { source: startSource(input.source, format) };
    case 'SessionEnd':
      return { reason: endReason(input.reason ?? input.source, format) };
    case 'UserPromptSubmit':
      return { prompt: input.prompt };
    case 'PreToolUse':
      return { ...tool, ...(approval && input.effort && { effort: input.effort }) };
    case 'PermissionRequest':
      return {
        ...tool,
        ...(approval && { permission_suggestions: permissionSuggestions(input) }),
      };
    case 'PostToolUse':
    case 'PostToolUseFailure':
      return {
        ...tool,
        tool_response: input.tool_response,
        ...(input.is_error && { error: input.error, is_error: true }),
        ...(approval && { duration_ms: input.tool_duration_ms }),
      };
    case 'Stop':
    case 'SubagentStop':
      return {
        stop_hook_active: input.stop_hook_active === true,
        last_assistant_message: input.last_assistant_message,
        ...(input.hook_event_name === 'SubagentStop' && { agent_transcript_path: transcript }),
      };
    case 'SubagentStart':
      return { agent_type: input.agent_type, agent_id: input.agent_id };
    case 'PreCompact':
      return { trigger, ...(approval && { custom_instructions: input.custom_instructions ?? '' }) };
    case 'PostCompact':
      return { trigger, compact_summary: input.compact_summary ?? input.summary };
    case 'CompactFailed':
      return { trigger, error: input.error };
    case 'TurnCancelled':
    case 'TurnFailed':
      return { status: input.status, error: input.error };
  }
}

export function wireInput(rule: HookRule, input: HookInput) {
  const format = rule.format ?? 'native';
  const tool =
    input.tool_name && input.tool_input && format !== 'native'
      ? projectTool(input.tool_name, input.tool_input, format, input.cwd, input.shell)
      : undefined;
  const projected = tool ? { ...input, tool_name: tool.name, tool_input: tool.input } : input;
  const event = rule.event;
  const after = event === 'PostToolUse' || event === 'PostToolUseFailure';
  const response =
    after && format !== 'native'
      ? format === 'claude'
        ? claudeResponse(input)
        : codexResponse(input)
      : input.tool_response;
  const view = { ...projected, hook_event_name: event, tool_response: response };
  return {
    view,
    async stdin(transcripts?: Pick<HookTranscripts, 'paths'>) {
      if (format === 'native') return JSON.stringify(view);
      const paths = (await transcripts?.paths(format)) ?? { current: null };
      return JSON.stringify({
        ...shared(view, format, paths),
        ...payload(view, format, paths.current),
      });
    },
    restore(result: HookDecision) {
      if (!tool || !result.input) return result;
      return { ...result, input: tool.restore(result.input) };
    },
  };
}
