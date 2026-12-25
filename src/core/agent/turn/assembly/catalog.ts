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
  prepareTools?: (tools: ToolDefinition[], window: number, model: string) => ToolDefinition[];
  loadTools(mode: ExecutionMode): Promise<ToolDefinition[]>;
}
interface BoundCatalog {
  mode: ExecutionMode;
  route: string;
  definitions: ToolDefinition[];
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
function unique(tools: readonly ToolDefinition[]) {
  const names = new Map<string, ToolDefinition>();
  for (const tool of tools) {
    if (!tool.name.trim() || tool.name.includes('\0')) throw new Error('Invalid tool identifier');
    if (names.has(tool.name)) throw new Error('Ambiguous tool registration: ' + tool.name);
    names.set(tool.name, tool);
  }
  return names;
}
export class TurnCatalog {
  private current?: BoundCatalog;
  private readonly publication = new Publication(
    (name) => (this.canDispatch(name) ? this.current?.executable.get(name)?.execute : undefined),
    permissionChanged,
  );
  private readonly prefixes = new CatalogPrefix();
  private serial = 0;
  private generation = 0;
  private revision = new AbortController();
  get signal() {
    return this.revision.signal;
  }
  private invalidate() {
    const last = this.revision;
    this.revision = new AbortController();
    this.generation++;
    this.rebuild();
    last.abort(new Error('The active tool catalog changed.'));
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
    return this.program
      ? name !== MCP_INVOKE_TOOL
      : name !== 'run_code' && name !== 'save_run_code_script';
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
  canDispatch(name: string) {
    return (
      this.publication.usable &&
      this.visible(name) &&
      (!this.source ||
        Boolean(this.current?.executable.has(name) && this.source.getMode() === this.current.mode))
    );
  }
  canBind(name: string) {
    if (!this.program || directOnly.has(name) || !this.canDispatch(name)) return false;
    const tool = this.current?.executable.get(name);
    return tool?.exposure !== 'model-only';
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
    return this.prefixes.project(model, this.generation, prompt, this.bindings());
  }
  activate(api: CatalogApi) {
    const names = this.declared();
    if (api.getActiveTools().join('\0') !== names.join('\0')) api.setActiveTools(names);
  }
  register(api: CatalogApi, definitions: ToolDefinition[], mode: ExecutionMode, model: ModelKey) {
    const source = this.source;
    if (!source) return;
    const prepared =
      source.prepareTools?.(definitions, model.contextWindow, model.id) ?? definitions;
    const active = unique(prepared);
    const declarations = unique(source.stableTools);
    const executable = new Map<string, ToolDefinition>();
    for (const name of [...active.keys()].sort()) {
      const tool = active.get(name);
      if (!tool) continue;
      const stable = declarations.get(name);
      if (!stable || stable.exposure !== tool.exposure) declarations.set(name, tool);
      else if (stable.parameters !== tool.parameters)
        declarations.set(name, { ...stable, parameters: tool.parameters });
      executable.set(
        name,
        bindToolPermissions(this.wrap(tool), source.owner, mode, source.getMode),
      );
    }
    try {
      this.publication.publish(api, declarations.values(), () => source.getMode() === mode);
    } catch (error) {
      if (this.publication.needsRecovery) this.invalidate();
      throw error;
    }
    this.current = {
      mode,
      route: modelIdentity(model),
      definitions,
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
      const changed = last.mode !== mode || this.publication.needsRecovery;
      const tools = changed ? await source.loadTools(mode) : last.definitions;
      signal?.throwIfAborted();
      if (serial !== this.serial) throw new Error('Tool catalog refresh superseded');
      if (source.getMode() !== mode) continue;
      if (changed || last.route !== modelIdentity(model)) this.register(api, tools, mode, model);
      this.activate(api);
      return mode;
    }
    throw new Error('Permissions changed repeatedly during tool preparation');
  }
}
