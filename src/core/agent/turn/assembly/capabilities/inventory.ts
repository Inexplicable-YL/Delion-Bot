import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { authorityKey, ownerOf, type ToolOwner, type OwnerKind } from './ownership';
import { fingerprint } from '../identity';
export interface Capability {
  readonly name: string;
  readonly owner: Readonly<ToolOwner>;
  readonly authority: string;
  readonly mode: 'normal' | 'model-only' | 'deferred';
  readonly directOnly: boolean;
  readonly disabled: boolean;
  readonly active: boolean;
}
interface Input {
  active: ReadonlyMap<string, ToolDefinition>;
  declarations: ReadonlyMap<string, ToolDefinition>;
  disabled: ReadonlySet<string>;
  direct: ReadonlySet<string>;
}
export interface InventoryDelta {
  added: number;
  removed: number;
  replaced: number;
  ownerChanged: number;
  activated: number;
  retired: number;
  unchanged: number;
}
export interface InventorySnapshot {
  identity: string;
  owners: Record<OwnerKind, number>;
  declared: number;
  executable: number;
  disabled: number;
  deferred: number;
  modelOnly: number;
  inactive: number;
  connectorGroups: number;
  verifiedReads: number;
}
function snapshot(): InventorySnapshot {
  return {
    identity: '',
    owners: { host: 0, connector: 0, discovery: 0, program: 0, skill: 0 },
    declared: 0,
    executable: 0,
    disabled: 0,
    deferred: 0,
    modelOnly: 0,
    inactive: 0,
    connectorGroups: 0,
    verifiedReads: 0,
  };
}
export class CapabilityInventory {
  private readonly bindings = new Map<string, Capability>();
  private readonly summary = snapshot();
  private readonly namespaces = new Map<string, Set<string>>();
  constructor(input: Input) {
    const groups = new Set<string>();
    const facts: string[] = [];
    for (const [name, declaration] of input.declarations) {
      const active = input.active.get(name);
      const tool = active ?? declaration;
      const owner = ownerOf(tool);
      const directOnly = input.direct.has(name);
      const mode =
        tool.exposure === 'deferred'
          ? 'deferred'
          : tool.exposure === 'model-only'
            ? 'model-only'
            : 'normal';
      const disabled = input.disabled.has(name);
      const authority = authorityKey(tool, owner);
      if (owner.kind === 'connector' && active && directOnly)
        throw new Error('Connector conflicts with a reserved control: ' + name);
      if (owner.kind === 'connector' && owner.server) {
        groups.add(owner.server);
        const names = this.namespaces.get(owner.server) ?? new Set<string>();
        names.add(name);
        this.namespaces.set(owner.server, names);
      }
      const binding: Capability = Object.freeze({
        name,
        owner: Object.freeze(owner),
        authority,
        mode,
        directOnly,
        disabled,
        active: !!active,
      });
      this.bindings.set(name, binding);
      this.summary.declared++;
      if (!active) this.summary.inactive++;
      if (disabled) this.summary.disabled++;
      if (active && !disabled) {
        this.summary.executable++;
        this.summary.owners[owner.kind]++;
        if (mode === 'deferred') this.summary.deferred++;
        if (mode === 'model-only') this.summary.modelOnly++;
        if (owner.readOnly) this.summary.verifiedReads++;
      }
      facts.push(fingerprint([name, authority, directOnly, disabled, !!active]));
    }
    this.summary.identity = fingerprint(facts.sort());
    this.summary.connectorGroups = groups.size;
  }
  get(name: string) {
    return this.bindings.get(name);
  }
  server(name: string) {
    const owner = this.get(name)?.owner;
    if (
      owner?.kind !== 'connector' ||
      !owner.server ||
      !this.namespaces.get(owner.server)?.has(name)
    )
      return;
    return owner.server;
  }
  snapshot() {
    return { ...this.summary, owners: { ...this.summary.owners } };
  }
  compare(previous?: CapabilityInventory): InventoryDelta {
    const result: InventoryDelta = {
      added: 0,
      removed: 0,
      replaced: 0,
      ownerChanged: 0,
      activated: 0,
      retired: 0,
      unchanged: 0,
    };
    for (const [name, item] of this.bindings) {
      const before = previous?.get(name);
      if (!before) {
        result.added++;
        continue;
      }
      if (item.active && !before.active) result.activated++;
      if (before.active && !item.active) result.retired++;
      if (before.owner.key !== item.owner.key) result.ownerChanged++;
      if (
        before.authority !== item.authority ||
        before.disabled !== item.disabled ||
        before.active !== item.active
      )
        result.replaced++;
      else result.unchanged++;
    }
    if (previous)
      for (const name of previous.bindings.keys()) if (!this.bindings.has(name)) result.removed++;
    return result;
  }
}
