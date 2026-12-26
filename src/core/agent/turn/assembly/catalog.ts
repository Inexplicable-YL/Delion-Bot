import { bindOrigin } from './capabilities/ownership';
import { dependencyOf, DisclosureContinuity } from './capabilities/dependencies';
import { PublicationRevision } from './capabilities/revision';
import { capabilityVisible, canAccess, type Operation } from './capabilities/access';
import { CapabilityInventory } from './capabilities/inventory';
import { CapabilityLifecycle } from './capabilities/lifecycle';
import { DelegationLedger } from './capabilities/delegation';
import { DefinitionIntake } from './definition';
import { disclosed, type CatalogStage } from './disclosure';
import type { ToolDisclosure } from '../../../capabilities/tool-search';
import { Publication } from './publication';
import { CatalogPrefix, modelIdentity, type ModelKey } from './prefix';
import type { ExtensionAPI, ToolDefinition } from '@earendil-works/pi-coding-agent';
import { MCP_INVOKE_TOOL } from '../../../capabilities/tool-search';
import { directOnly } from '../../../capabilities/run-code';

import { bindToolPermissions } from '../../permissions/live-permissions';
import type { ExecutionMode } from '../../sandbox/mode';

export type CatalogApi = Pick<ExtensionAPI, 'registerTool' | 'getActiveTools' | 'setActiveTools'>;
export interface CatalogSource {
  owner: string;
  mode: ExecutionMode;
  getMode(): ExecutionMode;
  stableTools: ToolDefinition[];
  disclosure?: ToolDisclosure;
  revision?: () => number;
  revisionSignal?: () => AbortSignal;
  stageTools?: (tools: ToolDefinition[], window: number, model: string) => CatalogStage;
  prepareTools?: (tools: ToolDefinition[], window: number, model: string) => ToolDefinition[];
  loadTools(mode: ExecutionMode): Promise<ToolDefinition[]>;
}
interface BoundCatalog {
  revision?: number;
  mode: ExecutionMode;
  route: string;
  definitions: ToolDefinition[];
  original: ReadonlyMap<string, ToolDefinition>;
  executable: ReadonlyMap<string, ToolDefinition>;
  declarations: ReadonlyMap<string, ToolDefinition>;
}
export function permissionChanged() {
  return {
    content: [
      {
        type: 'text' as const,
        text: 'This operation is unavailable under the current session permissions.',
      },
    ],
    details: { errorCode: 'PERMISSION_CHANGED' },
    isError: true,
  };
}
export class TurnCatalog {
  private current?: BoundCatalog;
  private readonly lifecycle = new CapabilityLifecycle();
  readonly delegations = new DelegationLedger({
    lookup: (name) => this.lifecycle.inventory?.get(name),
    loaded: (name) => this.canInvoke(name, MCP_INVOKE_TOOL),
  });
  capability(name: string) {
    return this.lifecycle.inventory?.get(name);
  }
  connectorServer(name: string) {
    return this.lifecycle.inventory?.server(name);
  }
  inventory() {
    return this.lifecycle.inventory?.snapshot();
  }
  private readonly publication = new Publication(
    (name) => (this.canDispatch(name) ? this.current?.executable.get(name)?.execute : undefined),
    permissionChanged,
  );
  private readonly prefixes = new CatalogPrefix();
  private serial = 0;
  private generation = 0;
  private readonly revision = new PublicationRevision();
  signalFor(name: string) {
    return dependencyOf(this.capability(name)) === 'local' ? this.revision.local() : this.signal;
  }
  get signal() {
    return this.revision.current(this.source?.revisionSignal);
  }
  private invalidate() {
    this.generation++;
    this.delegations.clear();
    this.rebuild();
    this.revision.replace();
  }
  private disabled: ReadonlySet<string>;
  private program: boolean;
  constructor(
    private source: CatalogSource | undefined,
    disabled: readonly string[],
    program: boolean,
    private wrap: (tool: ToolDefinition) => ToolDefinition,
  ) {
    this.disabled = new Set(disabled);
    this.program = program;
  }
  get epoch() {
    return this.generation;
  }
  get mode() {
    return this.current?.mode;
  }
  get fresh() {
    return this.publication.usable && this.current?.revision === this.source?.revision?.();
  }
  get ptc() {
    return this.program;
  }
  setProgram(enabled: boolean) {
    if (enabled === this.program) return;
    this.program = enabled;
    this.invalidate();
  }
  visible(name: string) {
    if (this.disabled.has(name)) return false;
    return capabilityVisible(name, this.program);
  }
  available() {
    return Array.from(this.current?.executable.keys() ?? [])
      .filter((name) => this.visible(name))
      .sort();
  }
  bindings() {
    const current = this.current;
    if (!current) return [];
    return this.available().flatMap((name) => current.executable.get(name) ?? []);
  }
  private permitted(name: string, operation: Operation, parent?: string) {
    const source = this.source;
    if (!source)
      return (
        this.visible(name) && (operation !== 'bind' || (this.program && !directOnly.has(name)))
      );
    const current = this.current;
    const inventory = this.lifecycle.inventory;
    if (!current || !inventory) return false;
    return canAccess(
      {
        inventory,
        session: source.owner,
        program: this.program,
        mode: current.mode,
        epoch: this.epoch,
        fresh:
          this.fresh ||
          (this.publication.usable && dependencyOf(this.capability(name)) === 'local'),
        active: source.getMode() === current.mode,
        lookup: (key) => current.executable.get(key),
        loaded: (tool) => disclosed(source.disclosure, tool),
      },
      name,
      operation,
      parent,
    );
  }
  canDispatch(name: string) {
    return this.permitted(name, 'dispatch');
  }
  canInvoke(name: string, parent?: string) {
    return this.permitted(name, 'invoke', parent);
  }
  canBind(name: string) {
    return this.permitted(name, 'bind');
  }
  declared() {
    const tools = this.current?.declarations;
    if (!tools) return [];
    return Array.from(tools.values())
      .filter((tool) => this.visible(tool.name) && tool.exposure !== 'deferred')
      .map((tool) => tool.name);
  }
  rebuild() {
    this.prefixes.clear();
  }
  prefix(model: ModelKey, prompt: string) {
    const intake = new DefinitionIntake();
    const bindings = this.bindings().map((tool) => {
      const original = this.current?.original.get(tool.name);
      if (!original || original.namespace || original.name !== tool.name || this.source?.stageTools)
        return tool;
      const latest = intake.capture(original);
      return { ...tool, parameters: latest.parameters, description: latest.description };
    });
    return this.prefixes.project(model, this.generation, prompt, bindings);
  }
  activate(api: CatalogApi) {
    const names = this.declared();
    if (api.getActiveTools().join('\0') !== names.join('\0')) api.setActiveTools(names);
  }
  register(api: CatalogApi, definitions: ToolDefinition[], mode: ExecutionMode, model: ModelKey) {
    const source = this.source;
    if (!source) return;
    const revision = source.revision?.();
    const continuity = new DisclosureContinuity({
      get: (name) => this.capability(name),
      available: (name) => this.current?.executable.get(name),
      disclosure: source.disclosure,
    });
    const intake = new DefinitionIntake();
    const input = Array.from(intake.collect(definitions).values());
    const stage = source.stageTools?.(input, model.contextWindow, model.id);
    const prepared =
      stage?.tools ?? source.prepareTools?.(input, model.contextWindow, model.id) ?? input;
    const active = intake.collect(prepared);
    const declarations = intake.collect(source.stableTools);
    const executable = new Map<string, ToolDefinition>();
    for (const name of [...active.keys()].sort()) {
      const tool = active.get(name);
      if (!tool) continue;
      const stable = declarations.get(name);
      if (!stable || stable.exposure !== tool.exposure || tool.namespace || stable.namespace)
        declarations.set(name, tool);
      else if (stable.parameters !== tool.parameters)
        declarations.set(name, { ...stable, parameters: tool.parameters });
      executable.set(
        name,
        bindOrigin(tool, bindToolPermissions(this.wrap(tool), source.owner, mode, source.getMode)),
      );
    }
    const inventory = new CapabilityInventory({
      active,
      declarations,
      disabled: this.disabled,
      direct: directOnly,
    });
    const route = modelIdentity(model);
    const publication = this.lifecycle.prepare({
      owner: source.owner,
      mode,
      route,
      inventory,
      revision,
      program: this.program,
    });
    try {
      this.publication.publish(
        api,
        declarations.values(),
        () =>
          publication.current() &&
          source.getMode() === mode &&
          revision === source.revision?.() &&
          (stage?.current?.() ?? true),
        () => {
          stage?.commit();
          continuity.reconcile({
            get: (name) => inventory.get(name),
            available: (name) => executable.get(name),
            disclosure: source.disclosure,
          });
          publication.commit();
        },
      );
    } catch (error) {
      publication.fail(this.publication.needsRecovery);
      if (this.publication.needsRecovery) this.invalidate();
      throw error;
    }
    this.current = {
      mode,
      route,
      definitions: input,
      original: new Map(definitions.map((t) => [t.name, t])),
      revision,
      executable,
      declarations,
    };
    this.invalidate();
  }
  async refresh(api: CatalogApi, model: ModelKey, signal?: AbortSignal) {
    const source = this.source;
    if (!source || !this.current) throw new Error('Tool catalog is not initialized');
    const serial = ++this.serial;
    for (let attempt = 0; attempt < 8; attempt++) {
      signal?.throwIfAborted();
      const mode = source.getMode();
      const last = this.current;
      const changed = last.mode !== mode || this.publication.needsRecovery || !this.fresh;
      const before = source.revision?.();
      const tools = changed ? await source.loadTools(mode) : last.definitions;
      signal?.throwIfAborted();
      if (serial !== this.serial) throw new Error('Tool catalog refresh superseded');
      if (source.getMode() !== mode || before !== source.revision?.()) continue;
      if (changed || last.route !== modelIdentity(model)) this.register(api, tools, mode, model);
      this.activate(api);
      return mode;
    }
    throw new Error('Permissions changed repeatedly during tool preparation');
  }
}
