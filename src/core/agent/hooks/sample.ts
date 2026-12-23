import { z } from 'zod';
import { stripVTControlCharacters } from 'node:util';
import type { HookSample } from '../../protocol/hook-inspection';
import { isToolResult, type HookInput, type HookPayload } from './events';

const sampleFields = z.strictObject({
  model: z.string().optional(),
  permission_mode: z.string().optional(),
  effort: z.object({ level: z.string() }).optional(),
  prompt: z.string().optional(),
  source: z.string().optional(),
  agent_type: z.string().optional(),
  agent_id: z.string().optional(),
  parent_session_id: z.string().nullable().optional(),
  tool_input: z.record(z.string(), z.json()).optional(),
  tool_name: z.string().optional(),
  tool_response: z.json().optional(),
  tool_structured_response: z.json().optional(),
  tool_duration_ms: z.number().nonnegative().optional(),
  permission_suggestions: z.array(z.json()).optional(),
  permission_request: z.record(z.string(), z.json()).optional(),
  trigger: z.string().optional(),
  custom_instructions: z.string().optional(),
  compact_summary: z.string().optional(),
  summary: z.string().optional(),
  stop_hook_active: z.boolean().optional(),
  last_assistant_message: z.string().optional(),
  reason: z.string().optional(),
  status: z.string().optional(),
  error: z.string().optional(),
});
const sampleArgs = z.record(z.string(), z.json());
function exampleTool(target: string, input: string) {
  if (input.trimStart().startsWith('{')) return sampleArgs.parse(JSON.parse(input));
  switch (target.toLowerCase()) {
    case 'bash':
    case 'powershell':
    case 'command':
      return { command: input };
    case 'read':
    case 'find':
    case 'ls':
    case 'mkdir':
      return { path: input };
    case 'edit':
      return { path: input, oldText: 'before', newText: 'after' };
    case 'write':
      return { path: input, content: 'example' };
    case 'grep':
      return { pattern: input };
    case 'web_fetch':
      return { url: input };
    case 'web_search':
      return { query: input };
    case 'task':
      return { prompt: input };
    default:
      return { input };
  }
}

function sampleResponse(response: string) {
  const text = response.trim();
  if (text.startsWith('{') || text.startsWith('[')) {
    const parsed: unknown = JSON.parse(text);
    return { tool_structured_response: parsed, tool_response: [{ type: 'text', text }] };
  }
  return { tool_response: [{ type: 'text', text: response }] };
}

function examplePayload(sample: HookSample): HookPayload {
  const event = sample.rule.event;
  const { target, input, response } = sample;
  switch (event) {
    case 'SessionStart':
      return { source: target || 'startup' };
    case 'SessionEnd':
      return { source: target || 'close', reason: target || 'close' };
    case 'UserPromptSubmit':
      return { source: target || 'direct', prompt: input };
    case 'SubagentStart':
      return { agent_type: target || 'subagent', prompt: input, source: 'subagent' };
    case 'PreToolUse':
    case 'PostToolUse':
    case 'PostToolUseFailure':
    case 'PermissionRequest': {
      const name = target || 'command';
      const args = exampleTool(name, input);
      const failed = event === 'PostToolUseFailure';
      return {
        tool_name: name,
        tool_input: args,
        tool_use_id: 'sample-call',
        ...(event === 'PermissionRequest' && {
          permission_request: args,
          permission_suggestions: [{ label: name }],
        }),
        ...(isToolResult(event) && {
          ...sampleResponse(response),
          tool_duration_ms: 100,
          is_error: failed,
          ...(failed && { error: response }),
        }),
      };
    }
    case 'Stop':
    case 'SubagentStop':
      return {
        ...(event === 'SubagentStop'
          ? { agent_type: target || 'subagent' }
          : { status: target || 'completed' }),
        last_assistant_message: input,
        stop_hook_active: false,
      };
    case 'PreCompact':
      return { trigger: target || 'manual', custom_instructions: input };
    case 'PostCompact':
      return { trigger: target || 'manual', compact_summary: input, summary: input };
    case 'CompactFailed':
      return { trigger: target || 'manual', error: input };
    case 'TurnFailed':
      return { status: target || 'failed', error: input };
    case 'TurnCancelled':
      return { status: target || 'cancelled', error: input };
  }
}

export function sampleInput(sample: HookSample, cwd: string): HookInput {
  const event = sample.rule.event;
  const child = event === 'SubagentStart' || event === 'SubagentStop';
  const raw = sample.input.trimStart();
  const manual = raw.startsWith('{') && !sample.target;
  const fields = manual ? sampleFields.parse(JSON.parse(raw)) : undefined;
  const payload = examplePayload(
    fields ? { ...sample, input: '', target: fields.tool_name ?? '' } : sample,
  );
  return {
    hook_event_name: event,
    session_id: 'sample-session',
    project_id: sample.rule.projectId ?? null,
    turn_id: 'sample-turn',
    prompt_id: 'sample-prompt',
    model: 'sample-model',
    transcript_path: null,
    permission_mode: 'approval',
    parent_session_id: child ? 'sample-parent' : null,
    ...(child && {
      parent_turn_id: 'parent-turn',
      parent_prompt_id: 'parent-prompt',
      agent_id: 'sample-session',
    }),
    shell: sample.shell ?? (process.platform === 'win32' ? 'cmd' : 'bash'),
    cwd,
    ...payload,
    ...fields,
  };
}

export function sampleOutput(output: HookSample['output']) {
  if (!output) return;
  return {
    code: output.code,
    stdout: stripVTControlCharacters(output.stdout).trim(),
    stderr: stripVTControlCharacters(output.stderr).trim(),
  };
}
