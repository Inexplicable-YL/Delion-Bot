import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { discloseConnectorTools, type ToolDisclosure } from '../../../capabilities/tool-search';
import { connectorDigest } from '../../../capabilities/connector-results';
export interface CatalogStage {
  tools: ToolDefinition[];
  commit: () => void;
  current?: () => boolean;
}
interface Input {
  tools: ToolDefinition[];
  connectors: ReadonlySet<string>;
  disabled: ReadonlySet<string>;
  disclosure: ToolDisclosure;
  model: string;
  window: number;
  enabled: boolean;
  publish: (model: string, window: number) => void;
}
function fork(live: ToolDisclosure): ToolDisclosure {
  return {
    deferred: [],
    loaded: new Set(live.loaded),
    loadedSchemas: new Map(live.loadedSchemas),
    fragments: new Map(live.fragments),
  };
}
function loadedDefinitions(staged: ToolDisclosure) {
  const definitions = new Map(staged.deferred.map((tool) => [tool.name, tool]));
  for (const [name, digest] of staged.loadedSchemas) {
    const current = definitions.get(name);
    if (!current || !staged.loaded.has(name) || connectorDigest(current) !== digest) {
      staged.loaded.delete(name);
      staged.loadedSchemas.delete(name);
    }
  }
  for (const name of staged.loaded) if (!staged.loadedSchemas.has(name)) staged.loaded.delete(name);
}
export function prepareDisclosure(input: Input): CatalogStage {
  const { tools, connectors, disabled, disclosure, model, window, enabled } = input;
  const prior = disclosure.deferred;
  const staged = fork(disclosure);
  const builtin: ToolDefinition[] = [];
  const candidates: ToolDefinition[] = [];
  for (const tool of tools) {
    if (!connectors.has(tool.name)) {
      builtin.push(tool);
      continue;
    }
    if (!disabled.has(tool.name)) candidates.push(tool);
  }
  const surface = discloseConnectorTools(staged, candidates, enabled, window, model);
  loadedDefinitions(staged);
  let published = false;
  const current = () => !published && disclosure.deferred === prior;
  return {
    tools: [...builtin, ...surface],
    current,
    commit() {
      if (!current()) throw new Error('Obsolete connector catalog');
      input.publish(model, window);
      published = true;
      disclosure.deferred = staged.deferred;
      disclosure.loaded = staged.loaded;
      disclosure.loadedSchemas = staged.loadedSchemas;
      disclosure.fragments = staged.fragments;
    },
  };
}
export function disclosed(disclosure: ToolDisclosure | undefined, tool: ToolDefinition) {
  if (tool.exposure !== 'deferred') return true;
  if (!disclosure?.loaded.has(tool.name)) return false;
  const known = disclosure.loadedSchemas.get(tool.name);
  return known !== undefined && known === connectorDigest(tool);
}
