import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { fingerprint } from '../identity';
export type OwnerKind = 'host' | 'connector' | 'discovery' | 'program' | 'skill';
export interface ToolOwner {
  kind: OwnerKind;
  key: string;
  readOnly?: boolean;
  server?: string;
}
interface Connector {
  approvalKey: string;
  server: string;
  readOnly: boolean;
}
const origins = new WeakMap<ToolDefinition['execute'], ToolOwner>();
export function ownConnector<T extends ToolDefinition>(tool: T, source: Connector): T {
  const key = fingerprint(['connector', source.approvalKey, source.server, source.readOnly]);
  const previous = origins.get(tool.execute);
  if (previous && previous.key !== key) throw new Error('Ambiguous connector tool owner');
  origins.set(tool.execute, {
    kind: 'connector',
    key,
    readOnly: source.readOnly,
    server: source.server,
  });
  return tool;
}
export function bindOrigin(original: ToolDefinition, wrapped: ToolDefinition) {
  const origin = origins.get(original.execute);
  if (!origin) return wrapped;
  const existing = origins.get(wrapped.execute);
  if (original.name !== wrapped.name || (existing && existing.key !== origin.key))
    throw new Error('Connector ownership mismatch');
  origins.set(wrapped.execute, origin);
  return wrapped;
}
export function ownerOf(tool: ToolDefinition): ToolOwner {
  const connector = origins.get(tool.execute);
  if (connector) return { ...connector };
  if (tool.namespace?.name)
    return {
      kind: 'connector',
      key: fingerprint(['namespace', tool.namespace.name, tool.name]),
      server: tool.namespace.name,
    };
  let kind: OwnerKind = 'host';
  switch (tool.name) {
    case 'tool_search':
    case 'mcp_invoke':
      kind = 'discovery';
      break;
    case 'run_code':
    case 'save_run_code_script':
      kind = 'program';
      break;
    case 'read_skill':
      kind = 'skill';
      break;
  }
  return { kind, key: fingerprint([kind, tool.name]) };
}
export function authorityKey(tool: ToolDefinition, owner: ToolOwner) {
  return fingerprint([
    owner.key,
    tool.name,
    tool.parameters,
    tool.namespace,
    tool.exposure,
    tool.description,
  ]);
}
