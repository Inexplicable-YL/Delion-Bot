import { compatibleOutput } from './compatible-output';
import { updatesSchema, policyOwner } from './permission-updates';
import { replacementContent } from './replacement';
import { compatibleResult } from './tool-response';
import { stripVTControlCharacters } from 'node:util';
import { z } from 'zod';
import {
  availableHookActions,
  type HookEvent,
  type HookRule,
} from '../../protocol/hook-preferences';
import type { CommandResult } from './command';
import {
  combine,
  isFinalEvent,
  isPermission,
  isStop,
  isToolResult,
  type HookDecision,
  type HookInput,
} from './events';

const verdict = z.enum(['allow', 'deny', 'ask', 'defer', 'block', 'approve']);
const reason = z.string().trim().min(1);
const updatedInput = z.record(z.string(), z.json());
const permission = z.strictObject({
  behavior: verdict,
  message: reason.optional(),
  interrupt: z.boolean().optional(),
  updatedInput: updatedInput.optional(),
  updatedPermissions: updatesSchema.optional(),
});
const common = {
  additionalContext: z.string().optional(),
  updatedInput: updatedInput.optional(),
  updatedResult: z.unknown().optional(),
  updatedToolOutput: z.unknown().optional(),
  updatedMCPToolOutput: z.unknown().optional(),
  permissionDecision: verdict.optional(),
  permissionDecisionReason: reason.optional(),
  decision: z.union([verdict, permission]).optional(),
};
const outputSchema = z.strictObject({
  ...common,
  systemMessage: z.string().optional(),
  reason: reason.optional(),
  continue: z.boolean().optional(),
  stopReason: reason.optional(),
  suppressOutput: z.boolean().optional(),
  continuePrompt: reason.optional(),
  hookSpecificOutput: z
    .strictObject({
      ...common,
      hookEventName: z.string(),
    })
    .optional(),
});
type Output = z.output<typeof outputSchema>;

function invalid(): never {
  throw new Error('HOOK_INVALID_OUTPUT');
}

function validateTree(value: unknown) {
  const pending = [{ value, depth: 0 }];
  let visited = 0;
  while (pending.length) {
    const next = pending.pop()!;
    if (++visited > 10000 || next.depth > 64) invalid();
    if (typeof next.value === 'number' && !Number.isFinite(next.value)) invalid();
    if (!next.value || typeof next.value !== 'object') continue;
    for (const [key, child] of Object.entries(next.value)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') invalid();
      if (visited + pending.length >= 10000) invalid();
      pending.push({ value: child, depth: next.depth + 1 });
    }
  }
}

export function cleanText(value: string) {
  return stripVTControlCharacters(value)
    .replace(/\p{Cc}/gu, (part) => (part === '\n' || part === '\t' ? part : ''))
    .trim();
}

function universal(output: Output): HookDecision {
  return {
    ...(output.systemMessage && { notice: cleanText(output.systemMessage) }),
    ...(output.suppressOutput && { suppressOutput: true }),
  };
}

function resultReplacement(output: Output, event: HookInput) {
  const specific = output.hookSpecificOutput;
  const values = [
    specific?.updatedResult,
    output.updatedResult,
    specific?.updatedToolOutput,
    output.updatedToolOutput,
    specific?.updatedMCPToolOutput,
    output.updatedMCPToolOutput,
  ];
  const provided = values.filter((value) => value !== undefined);
  if (!provided.length) return;
  if (provided.length !== 1 || !isToolResult(event.hook_event_name)) invalid();
  if (
    (specific?.updatedMCPToolOutput !== undefined || output.updatedMCPToolOutput !== undefined) &&
    !event.mcp_server
  )
    invalid();
  if (
    (specific?.updatedToolOutput !== undefined || output.updatedToolOutput !== undefined) &&
    !event.mcp_server &&
    !compatibleResult(event.tool_response, provided[0])
  )
    invalid();
  return replacementContent(
    event,
    provided[0],
    specific?.updatedToolOutput !== undefined || output.updatedToolOutput !== undefined,
  );
}

function block(event: HookEvent, message: string): HookDecision {
  if (isStop(event)) return { followUp: message };
  if (isToolResult(event)) return { context: message };
  if (availableHookActions(event).includes('block') || event === 'SessionStart')
    return { block: message };
  return { notice: message };
}

function structured(rule: HookRule, event: HookInput, raw: unknown): HookDecision {
  validateTree(raw);
  const output: Output =
    rule.format && rule.format !== 'native'
      ? compatibleOutput(rule.format, rule.event, raw)
      : outputSchema.parse(raw);
  const specific = output.hookSpecificOutput;
  const name = rule.event;
  if (specific && specific.hookEventName !== name) invalid();
  if (output.continuePrompt && !isStop(name)) invalid();
  if (output.stopReason && output.continue !== false) invalid();
  const base = universal(output);
  if (output.continue === false) {
    const message = cleanText(output.stopReason ?? output.reason ?? rule.name) || rule.name;
    if (rule.format === 'codex' && isToolResult(name))
      return { ...base, context: combine(specific?.additionalContext, output.reason ?? message) };
    if (isFinalEvent(name)) return { ...base, notice: base.notice ?? message };
    return { ...base, halt: true, block: message };
  }
  const choices = [
    specific?.permissionDecision,
    output.permissionDecision,
    specific?.decision,
    output.decision,
  ].filter((item) => item !== undefined);
  if (choices.length > 1) invalid();
  const decision = choices[0];
  const details = typeof decision === 'object' ? decision : undefined;
  const behavior = typeof decision === 'string' ? decision : details?.behavior;
  const inputs = [specific?.updatedInput, output.updatedInput, details?.updatedInput].filter(
    (item) => item !== undefined,
  );
  if (inputs.length > 1) invalid();
  const input = inputs[0];
  const message =
    specific?.permissionDecisionReason ??
    output.permissionDecisionReason ??
    details?.message ??
    output.reason;
  if (message && !behavior) invalid();
  const denied = behavior === 'deny' || behavior === 'block';
  if (details?.interrupt && (name !== 'PermissionRequest' || !denied)) invalid();
  if (input && (!isPermission(name) || denied || behavior === 'defer')) invalid();
  if (input && name === 'PermissionRequest' && behavior !== 'allow') invalid();
  const changes = details?.updatedPermissions;
  if (
    changes?.length &&
    (name !== 'PermissionRequest' ||
      behavior !== 'allow' ||
      !rule.allowApproval ||
      rule.format === 'codex')
  )
    invalid();
  const text = cleanText(message ?? rule.name) || rule.name;
  const context = combine(output.additionalContext, specific?.additionalContext);
  const result = resultReplacement(output, event);
  if (context && !availableHookActions(name).includes('context')) invalid();
  if (
    behavior &&
    !denied &&
    !isPermission(name) &&
    !(name === 'PreCompact' && behavior === 'defer')
  )
    invalid();
  if (
    denied &&
    !availableHookActions(name).includes('block') &&
    !isToolResult(name) &&
    !isStop(name) &&
    name !== 'SessionStart'
  )
    invalid();
  if (isStop(name))
    return {
      ...base,
      followUp: combine(output.continuePrompt, denied ? text : undefined, context),
    };
  if (isToolResult(name))
    return { ...base, context: combine(context, denied ? text : undefined), result };
  if (denied && name === 'PreCompact' && rule.format === 'claude') return { ...base, defer: text };
  if (denied) return { ...base, block: text, halt: details?.interrupt };
  if (behavior === 'defer') {
    return { ...base, defer: text };
  }
  if (behavior === 'ask') return { ...base, ask: text, input, context };
  return {
    ...base,
    input,
    context,
    ...(changes?.length && { permissionChanges: [{ owner: policyOwner(rule), changes }] }),
    ...((behavior === 'allow' || behavior === 'approve') &&
      rule.allowApproval &&
      !(rule.format === 'codex' && name === 'PreToolUse') && { allow: true }),
  };
}

function parseSuccess(rule: HookRule, event: HookInput, stdout: string): HookDecision {
  if (!stdout) return {};
  if (stdout.startsWith('{') || (stdout.startsWith('[') && rule.format !== 'claude')) {
    try {
      return structured(rule, event, JSON.parse(stdout));
    } catch (error) {
      if (!(error instanceof SyntaxError) || rule.format !== 'claude') throw error;
    }
  }
  if (
    rule.event === 'SessionStart' ||
    rule.event === 'UserPromptSubmit' ||
    (rule.event === 'SubagentStart' && rule.format !== 'claude')
  )
    return { context: stdout };
  if (rule.format === 'claude' || rule.format === 'codex') return {};
  return { notice: cleanText(stdout) };
}

export function commandDecision(
  rule: HookRule,
  event: HookInput,
  output: CommandResult,
): HookDecision {
  if (output.code === 0) return parseSuccess(rule, event, output.stdout);
  if (output.code !== 2) throw new Error('EXIT_' + output.code);
  const reason = cleanText(output.stderr) || rule.name;
  const rejection: HookDecision =
    rule.event === 'PreCompact' && rule.format === 'claude'
      ? { defer: reason }
      : block(rule.event, reason);
  if (!output.stdout.startsWith('{')) return rejection;
  let decision: HookDecision;
  try {
    decision = parseSuccess(rule, event, output.stdout);
  } catch {
    return rejection;
  }
  if (decision.halt || decision.block) return decision;
  return {
    ...rejection,
    notice: decision.notice ?? rejection.notice,
    context: combine(decision.context, rejection.context),
    followUp: decision.followUp ?? rejection.followUp,
  };
}
