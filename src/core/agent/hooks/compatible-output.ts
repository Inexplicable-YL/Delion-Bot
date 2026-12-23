import { z } from 'zod';
import type { HookEvent, HookFormat } from '../../protocol/hook-preferences';
import { isPermission, isToolResult } from './events';
import { updatesSchema } from './permission-updates';

const command = z.record(z.string(), z.json());
const reason = z.string().trim().min(1);
const controls = z.strictObject({
  continue: z.boolean().optional(),
  stopReason: z.string().optional(),
  suppressOutput: z.boolean().optional(),
  systemMessage: z.string().optional(),
  decision: z.enum(['approve', 'block']).optional(),
  reason: reason.optional(),
  hookSpecificOutput: z.unknown().optional(),
  terminalSequence: z.unknown().optional(),
});

const context = {
  hookEventName: z.string(),
  additionalContext: z.string().optional(),
};
const simple = z.strictObject(context);
const start = simple.extend({
  initialUserMessage: z.string().optional(),
  sessionTitle: z.string().optional(),
  watchPaths: z.array(z.string()).optional(),
  reloadSkills: z.boolean().optional(),
});
const submission = simple.extend({
  sessionTitle: z.string().optional(),
  suppressOriginalPrompt: z.boolean().optional(),
});
const beforeTool = simple.extend({
  permissionDecision: z.enum(['allow', 'deny', 'ask', 'defer']).optional(),
  permissionDecisionReason: reason.optional(),
  updatedInput: command.optional(),
});
const response = simple.extend({
  classifierContext: z.string().optional(),
  updatedToolOutput: z.unknown().optional(),
  updatedMCPToolOutput: z.unknown().optional(),
});
const request = z.strictObject({
  hookEventName: z.literal('PermissionRequest'),
  decision: z
    .strictObject({
      behavior: z.enum(['allow', 'deny']),
      message: reason.optional(),
      interrupt: z.boolean().optional(),
      updatedInput: command.optional(),
      updatedPermissions: updatesSchema.optional(),
    })
    .optional(),
});

function invalid(): never {
  throw new Error('HOOK_INVALID_OUTPUT');
}

type Controls = Omit<z.output<typeof controls>, 'hookSpecificOutput' | 'terminalSequence'>;
function unsupported(value: Controls) {
  if (!value.systemMessage) invalid();
  return { systemMessage: value.systemMessage };
}

function permissionRequest(raw: unknown, codex: boolean, base: Controls) {
  const parsed = request.parse(raw);
  const decision = parsed.decision;
  if (!decision) return { ...base, hookSpecificOutput: parsed };
  if (codex && (decision.updatedInput || decision.updatedPermissions || decision.interrupt))
    return unsupported(base);
  if (decision.behavior === 'allow') {
    if (decision.interrupt || (!codex && decision.message)) invalid();
  } else if (decision.updatedInput || decision.updatedPermissions) invalid();
  return { ...base, hookSpecificOutput: parsed };
}

function preflight(raw: unknown, codex: boolean, base: Controls) {
  const parsed = beforeTool.parse(raw);
  const { permissionDecision: choice, permissionDecisionReason: why, updatedInput } = parsed;
  if (why && !choice) invalid();
  if (base.decision && (choice || updatedInput)) invalid();
  if (codex) {
    if (choice === 'ask' || choice === 'defer') return unsupported(base);
    if (choice === 'allow' && !updatedInput) return unsupported(base);
    if (choice === 'deny' && !why) invalid();
    if (updatedInput && choice !== 'allow') return unsupported(base);
  }
  if (choice === 'deny' && updatedInput) invalid();
  return { ...base, hookSpecificOutput: parsed };
}

function postflight(raw: unknown, codex: boolean, base: Controls) {
  const parsed = response.parse(raw);
  const { classifierContext, updatedToolOutput, updatedMCPToolOutput, ...common } = parsed;
  if (updatedToolOutput !== undefined && updatedMCPToolOutput !== undefined) invalid();
  if (
    codex &&
    (updatedToolOutput !== undefined ||
      updatedMCPToolOutput !== undefined ||
      classifierContext !== undefined)
  )
    return unsupported(base);
  return { ...base, hookSpecificOutput: { ...common, updatedToolOutput, updatedMCPToolOutput } };
}

function contextOutput(raw: unknown, event: HookEvent, codex: boolean) {
  if (!codex && event === 'SessionStart') {
    const { hookEventName, additionalContext } = start.parse(raw);
    return { hookEventName, additionalContext };
  }
  if (!codex && event === 'UserPromptSubmit') {
    const { hookEventName, additionalContext } = submission.parse(raw);
    return { hookEventName, additionalContext };
  }
  if (codex && (event === 'Stop' || event === 'SubagentStop')) invalid();
  if (
    !['SessionStart', 'SubagentStart', 'UserPromptSubmit', 'Stop', 'SubagentStop'].includes(event)
  )
    invalid();
  return simple.parse(raw);
}

function checkDecision(value: Controls, event: HookEvent, codex: boolean) {
  if (!value.decision) {
    if (value.reason) invalid();
    return;
  }
  if (value.decision === 'approve') {
    if (event !== 'PreToolUse' || codex || value.reason) invalid();
    return;
  }
  if (!value.reason) invalid();
  if (event === 'PreCompact' && !codex) return;
  if (
    ![
      'UserPromptSubmit',
      'PreToolUse',
      'PostToolUse',
      'PostToolUseFailure',
      'Stop',
      'SubagentStop',
    ].includes(event)
  )
    invalid();
}

export function compatibleOutput(
  format: Exclude<HookFormat, 'native'>,
  event: HookEvent,
  raw: unknown,
) {
  const { terminalSequence, hookSpecificOutput: specific, ...base } = controls.parse(raw);
  const codex = format === 'codex';
  if (codex && terminalSequence !== undefined) invalid();
  checkDecision(base, event, codex);
  if (
    specific !== undefined &&
    (!specific ||
      typeof specific !== 'object' ||
      !('hookEventName' in specific) ||
      specific.hookEventName !== event)
  )
    invalid();
  if (codex) {
    if (isPermission(event) && (base.continue === false || base.stopReason !== undefined))
      return unsupported(base);
    if ((isPermission(event) || isToolResult(event)) && base.suppressOutput)
      return unsupported(base);
  }
  if (event === 'SessionEnd' || (!codex && (event === 'PreCompact' || event === 'PostCompact'))) {
    if (specific !== undefined) invalid();
    if (event === 'PreCompact' && base.decision)
      return { decision: base.decision, reason: base.reason };
    return {};
  }
  if (event === 'SubagentStart' || (!codex && event === 'SessionStart')) delete base.continue;
  if (base.continue !== false) delete base.stopReason;
  if (specific === undefined) return base;
  if (event === 'PermissionRequest') return permissionRequest(specific, codex, base);
  if (event === 'PreToolUse') return preflight(specific, codex, base);
  if (isToolResult(event)) return postflight(specific, codex, base);
  return { ...base, hookSpecificOutput: contextOutput(specific, event, codex) };
}
