import { isDeepStrictEqual } from 'node:util';
import { validateToolArguments } from '../../execution/value';
import type { Capability } from './inventory';
interface Delegation {
  parent: string;
  target: string;
  input: Record<string, unknown>;
  authority: string;
  used: boolean;
  child?: string;
}
export type DelegationIssue =
  'malformed' | 'not_loaded' | 'scope' | 'target' | 'changed' | 'consumed' | 'arguments';
export function delegationError(issue: DelegationIssue) {
  switch (issue) {
    case 'malformed':
      return 'Expected a connector name and a JSON argument object.';
    case 'not_loaded':
      return 'The connector has not been loaded. Call tool_search with its name first, then call mcp_invoke again.';
    case 'scope':
      return 'This connector call has no active delegating operation.';
    case 'target':
      return 'The requested connector does not match the delegated target.';
    case 'changed':
      return 'The connector definition changed after approval.';
    case 'consumed':
      return 'The connector request has already been dispatched.';
    case 'arguments':
      return 'The connector arguments changed after approval.';
  }
}
interface Parent {
  id: string;
  input: Record<string, unknown>;
}
interface Child {
  id: string;
  name: string;
  input: Record<string, unknown>;
}
interface Source {
  lookup: (name: string) => Capability | undefined;
  loaded: (name: string) => boolean;
}
function eligible(source: Source, name: string) {
  const capability = source.lookup(name);
  if (
    !capability?.active ||
    capability.disabled ||
    capability.owner.kind !== 'connector' ||
    capability.mode !== 'deferred' ||
    !source.loaded(name)
  )
    return;
  return capability;
}
export class DelegationLedger {
  private readonly grants = new Map<string, Delegation>();
  constructor(private readonly source: Source) {}
  authorize(parent: Parent): DelegationIssue | undefined {
    this.grants.delete(parent.id);
    if (!validateToolArguments(parent.input).valid) return 'malformed';
    const name = parent.input.tool_name;
    const input = parent.input.arguments === undefined ? {} : parent.input.arguments;
    if (typeof name !== 'string' || !name.trim() || !validateToolArguments(input).valid)
      return 'malformed';
    const capability = eligible(this.source, name);
    if (!capability) return 'not_loaded';
    this.grants.set(parent.id, {
      parent: parent.id,
      target: name,
      input: structuredClone(input as Record<string, unknown>),
      authority: capability.authority,
      used: false,
    });
  }
  claim(id: string, child: Child): DelegationIssue | undefined {
    const grant = this.grants.get(id);
    if (!grant || grant.parent !== id) return 'scope';
    if (grant.used) return 'consumed';
    if (grant.target !== child.name) return 'target';
    const current = eligible(this.source, child.name);
    if (!current || grant.authority !== current.authority) return 'changed';
    if (!validateToolArguments(child.input).valid || !isDeepStrictEqual(grant.input, child.input))
      return 'arguments';
    grant.used = true;
    grant.child = child.id;
  }
  verify(
    parent: string,
    child: string,
    name: string,
    input: Record<string, unknown>,
  ): DelegationIssue | undefined {
    if (!this.current(parent, child, name)) return 'changed';
    const grant = this.grants.get(parent);
    if (!grant || !validateToolArguments(input).valid || !isDeepStrictEqual(input, grant.input))
      return 'arguments';
  }
  current(parent: string, child: string, name: string) {
    const grant = this.grants.get(parent);
    return (
      !!grant?.used &&
      grant.child === child &&
      grant.target === name &&
      eligible(this.source, name)?.authority === grant.authority
    );
  }
  release(parent: string) {
    this.grants.delete(parent);
  }
  clear() {
    this.grants.clear();
  }
}
