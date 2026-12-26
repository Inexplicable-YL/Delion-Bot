import { channel } from 'node:diagnostics_channel';
import type { CapabilityInventory } from './inventory';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { MCP_INVOKE_TOOL } from '../../../../capabilities/tool-search';
const events = channel('nisyro.agent.turn.capability_access');
interface AccessInput {
  session: string;
  inventory: CapabilityInventory;
  program: boolean;
  mode: string;
  epoch: number;
  fresh: boolean;
  active: boolean;
  loaded: (tool: ToolDefinition) => boolean;
  lookup: (name: string) => ToolDefinition | undefined;
}
export type AccessReason =
  | 'disabled'
  | 'unavailable'
  | 'stale'
  | 'wrong_mode'
  | 'direct_only'
  | 'delegated_only'
  | 'not_disclosed'
  | 'model_only'
  | 'inactive'
  | 'unknown'
  | 'binding'
  | 'connector'
  | 'direct';
export type Operation = 'dispatch' | 'bind' | 'invoke';
interface Access {
  allowed: boolean;
  reason: AccessReason;
}
function denied(reason: AccessReason): Access {
  return { allowed: false, reason };
}
function allows(reason: AccessReason): Access {
  return { allowed: true, reason };
}
export function capabilityVisible(name: string, program: boolean) {
  return program
    ? name !== MCP_INVOKE_TOOL
    : name !== 'run_code' && name !== 'save_run_code_script';
}
export function decideAccess(
  input: AccessInput,
  name: string,
  operation: Operation,
  parent?: string,
): Access {
  if (!input.fresh) return denied('stale');
  if (!input.active) return denied('wrong_mode');
  const binding = input.inventory.get(name);
  if (!binding) return denied('unknown');
  if (binding.disabled) return denied('disabled');
  if (!binding.active) return denied('inactive');
  if (!capabilityVisible(name, input.program)) return denied('unavailable');
  const tool = input.lookup(name);
  if (!tool) return denied('unavailable');
  if (operation === 'dispatch') return allows('direct');
  if (operation === 'bind' || parent === 'run_code') {
    if (!input.program || binding.directOnly) return denied('direct_only');
    if (binding.mode === 'model-only') return denied('model_only');
    if (operation === 'bind') return allows('binding');
  }
  if (
    parent === MCP_INVOKE_TOOL &&
    (input.program || binding.owner.kind !== 'connector' || binding.mode !== 'deferred')
  )
    return denied('delegated_only');
  if (binding.mode === 'deferred') {
    if (parent !== MCP_INVOKE_TOOL && parent !== 'run_code') return denied('delegated_only');
    if (!input.loaded(tool)) return denied('not_disclosed');
    return allows('connector');
  }
  if (parent === 'run_code') return allows('binding');
  if (!parent && input.program && !binding.directOnly) return denied('delegated_only');
  return allows('direct');
}
export function canAccess(input: AccessInput, name: string, operation: Operation, parent?: string) {
  const result = decideAccess(input, name, operation, parent);
  if (events.hasSubscribers && operation === 'invoke') {
    const binding = input.inventory.get(name);
    events.publish({
      sessionId: input.session,
      mode: input.mode,
      epoch: input.epoch,
      program: input.program,
      kind: binding?.owner.kind,
      exposure: binding?.mode,
      delegated: parent === MCP_INVOKE_TOOL,
      programmatic: parent === 'run_code',
      allowed: result.allowed,
      reason: result.reason,
    });
  }
  return result.allowed;
}
