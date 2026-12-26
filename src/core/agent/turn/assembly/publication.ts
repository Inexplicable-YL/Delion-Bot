import type { ToolDefinition, ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { bindToolTimeout } from '../../tools/tool-timeout';
import { fingerprint } from './identity';
type Registrar = Pick<ExtensionAPI, 'registerTool'>;
type Execute = ToolDefinition['execute'];
type Result = Awaited<ReturnType<Execute>>;
interface Installed {
  definition: ToolDefinition;
  identity: string;
  token: symbol;
}
function identify(tool: ToolDefinition) {
  const {
    name,
    description,
    label,
    parameters,
    namespace,
    exposure,
    promptSnippet,
    promptGuidelines,
  } = tool;
  return fingerprint([
    name,
    label,
    description,
    parameters,
    namespace,
    exposure,
    promptSnippet,
    promptGuidelines,
  ]);
}
function detached(tool: ToolDefinition): ToolDefinition {
  return {
    ...tool,
    parameters: structuredClone(tool.parameters),
    ...(tool.namespace && { namespace: structuredClone(tool.namespace) }),
    ...(tool.promptGuidelines && { promptGuidelines: structuredClone(tool.promptGuidelines) }),
  };
}
function capture(tool: ToolDefinition) {
  const effective = bindToolTimeout(tool);
  const definition = detached({ ...tool, parameters: effective.parameters });
  return { definition, identity: identify(definition) };
}
export class Publication {
  private installed = new Map<string, Installed>();
  private uncertain = false;
  private publishing = false;
  constructor(
    private lookup: (name: string) => Execute | undefined,
    private unavailable: () => Result,
  ) {}
  get usable() {
    return !this.uncertain && !this.publishing;
  }
  get needsRecovery() {
    return this.uncertain;
  }
  private bind(record: Installed): ToolDefinition {
    const { name } = record.definition;
    return {
      ...detached(record.definition),
      execute: (...args) => {
        if (!this.usable || this.installed.get(name)?.token !== record.token)
          return Promise.resolve(this.unavailable());
        const invoke = this.lookup(name);
        if (!invoke) return Promise.resolve(this.unavailable());
        return invoke(...args);
      },
    };
  }
  publish(
    api: Registrar,
    tools: Iterable<ToolDefinition>,
    stillCurrent: () => boolean,
    commit?: () => void,
  ) {
    if (this.publishing) throw new Error('Cannot publish a tool catalog recursively');
    const next = new Map<string, Installed>();
    const changes: Installed[] = [];
    for (const tool of tools) {
      const prepared = capture(tool);
      const existing = this.installed.get(tool.name);
      if (existing && !this.uncertain && existing.identity === prepared.identity) {
        next.set(tool.name, existing);
        continue;
      }
      const record = { ...prepared, token: Symbol(tool.name) };
      next.set(tool.name, record);
      changes.push(record);
    }
    if (!stillCurrent()) throw new Error('Permissions changed before registering tools');
    this.publishing = true;
    try {
      for (const record of changes) api.registerTool(this.bind(record));
      if (!stillCurrent()) throw new Error('Permissions changed during tool registration');
      commit?.();
      this.installed = next;
      this.uncertain = false;
    } catch (error) {
      this.uncertain = true;
      throw error;
    } finally {
      this.publishing = false;
    }
  }
}
