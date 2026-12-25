import type { Capability } from './inventory';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { ToolDisclosure } from '../../../../capabilities/tool-search';
import { connectorDigest } from '../../../../capabilities/connector-results';
export type Dependency = 'local' | 'connectors' | 'program';
export function dependencyOf(capability: Capability | undefined): Dependency {
  switch (capability?.owner.kind) {
    case 'connector':
    case 'discovery':
      return 'connectors';
    case 'program':
      return capability.name === 'run_code' ? 'program' : 'local';
    default:
      return 'local';
  }
}
interface Source {
  get: (name: string) => Capability | undefined;
  available: (name: string) => ToolDefinition | undefined;
  disclosure?: ToolDisclosure;
}
interface Binding {
  name: string;
  authority: string;
  digest: string;
}
interface Page {
  digest: string;
  offset: number;
}
export class DisclosureContinuity {
  private readonly previous = new Map<string, Binding>();
  constructor(private readonly source: Source) {
    for (const definition of source.disclosure?.deferred ?? []) {
      const capability = source.get(definition.name);
      if (!capability?.active || capability.disabled) continue;
      this.previous.set(definition.name, {
        name: definition.name,
        authority: capability.authority,
        digest: connectorDigest(definition),
      });
    }
  }
  reconcile(next: Source) {
    const changed = new Set<string>();
    const removed = new Set<string>();
    const preserved = new Set<string>();
    const definitions = new Map(next.disclosure?.deferred.map((tool) => [tool.name, tool]));
    for (const prior of this.previous.values()) {
      const current = next.get(prior.name);
      const tool = definitions.get(prior.name);
      if (!current?.active || current.disabled || !tool || !next.available(prior.name)) {
        removed.add(prior.name);
        continue;
      }
      if (current.authority !== prior.authority || connectorDigest(tool) !== prior.digest)
        changed.add(prior.name);
      else preserved.add(prior.name);
    }
    const discarded = new Set<string>();
    const disclosure = next.disclosure;
    if (disclosure) {
      const invalidate = (name: string) => {
        if (disclosure.loaded.delete(name)) discarded.add(name);
        if (disclosure.fragments.delete(name)) discarded.add(name);
        disclosure.loadedSchemas.delete(name);
      };
      for (const name of changed) invalidate(name);
      for (const name of removed) invalidate(name);
      for (const name of disclosure.loaded) {
        const definition = definitions.get(name);
        if (
          !definition ||
          !next.get(name)?.active ||
          disclosure.loadedSchemas.get(name) !== connectorDigest(definition)
        )
          invalidate(name);
      }
      for (const [name, page] of disclosure.fragments) {
        const definition = definitions.get(name);
        if (!definition || !this.validPage(definition, page)) invalidate(name);
      }
    }
    return {
      changed: changed.size,
      removed: removed.size,
      preserved: preserved.size,
      discarded: discarded.size,
    };
  }
  private validPage(tool: ToolDefinition, page: Page) {
    return (
      Number.isSafeInteger(page.offset) && page.offset > 0 && page.digest === connectorDigest(tool)
    );
  }
}
