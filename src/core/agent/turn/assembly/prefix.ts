import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { fingerprint } from './identity';
export interface ModelKey {
  api?: string;
  id: string;
  provider: string;
  contextWindow: number;
  baseUrl?: string;
}
export function modelIdentity(model: ModelKey) {
  return fingerprint([model.api, model.provider, model.id, model.contextWindow, model.baseUrl]);
}
interface Snapshot {
  key: string;
  created: number;
  tools: ReadonlyMap<string, { parameters: ToolDefinition['parameters']; description: string }>;
}
export class CatalogPrefix {
  private snapshot?: Snapshot;
  constructor(
    private now: () => number = Date.now,
    private lifetime = 300000,
  ) {}
  clear() {
    this.snapshot = undefined;
  }
  project(model: ModelKey, epoch: number, prompt: string, bindings: readonly ToolDefinition[]) {
    const now = this.now();
    const key = fingerprint([
      modelIdentity(model),
      epoch,
      prompt,
      bindings.map((t) => [t.name, t.exposure]),
    ]);
    const current = this.snapshot;
    if (
      !current ||
      current.key !== key ||
      current.created > now ||
      now - current.created >= this.lifetime
    ) {
      const tools = new Map(
        bindings.map((tool) => [
          tool.name,
          { description: tool.description, parameters: structuredClone(tool.parameters) },
        ]),
      );
      this.snapshot = { key, created: now, tools };
    }
    const cache = this.snapshot!;
    return {
      prompt,
      tools: bindings.map((tool) => {
        const saved = cache.tools.get(tool.name);
        if (!saved) throw new Error('Tool catalog changed during prefix assembly');
        return {
          ...tool,
          description: saved.description,
          parameters: structuredClone(saved.parameters),
        };
      }),
    };
  }
}
