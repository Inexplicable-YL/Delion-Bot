import { createHash } from 'node:crypto';
import type { Api, Model } from '@earendil-works/pi-ai';

type Route = Pick<Model<Api>, 'id' | 'api' | 'provider' | 'baseUrl'>;
type Area = 'tools' | 'system' | 'messages';
type Fingerprint = { digest: string; bytes: number };
type Snapshot = {
  route: string;
  tools: Fingerprint;
  system: Fingerprint;
  messages: Fingerprint[];
};

export type PrefixComparison = {
  relation: 'initial' | 'route_change' | 'identical' | 'append' | 'diverged' | 'unavailable';
  area?: Area;
  sharedMessages: number;
  sharedBytes: number;
  previousMessages: number;
  currentMessages: number;
};

function fingerprint(value: unknown): Fingerprint {
  const json = JSON.stringify(value ?? null);
  return {
    digest: createHash('sha256').update(json).digest('base64'),
    bytes: Buffer.byteLength(json),
  };
}

function snapshot(model: Route, payload: unknown): Snapshot | undefined {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return;
  const body = payload as Record<string, unknown>;
  const messages = body.messages ?? body.input ?? body.contents;
  if (!Array.isArray(messages)) return;
  const route = fingerprint([
    model.provider,
    model.api,
    model.id,
    model.baseUrl,
    body.model,
    body.prompt_cache_key,
    body.prompt_cache_retention,
    body.cachedContent,
  ]).digest;
  const tools = fingerprint([body.tools, body.tool_choice, body.toolConfig]);
  const system = fingerprint([body.system, body.instructions, body.systemInstruction]);
  return { route, tools, system, messages: messages.map(fingerprint) };
}

function compare(previous: Snapshot | undefined, current: Snapshot | undefined): PrefixComparison {
  const result: PrefixComparison = {
    relation: 'unavailable',
    sharedMessages: 0,
    sharedBytes: 0,
    previousMessages: previous?.messages.length ?? 0,
    currentMessages: current?.messages.length ?? 0,
  };
  if (!current) return result;
  if (!previous) return { ...result, relation: 'initial' };
  if (previous.route !== current.route) return { ...result, relation: 'route_change' };
  for (const area of ['tools', 'system'] as const) {
    if (previous[area].digest !== current[area].digest)
      return { ...result, relation: 'diverged', area };
  }
  for (const [index, item] of previous.messages.entries()) {
    if (item.digest !== current.messages[index]?.digest)
      return { ...result, relation: 'diverged', area: 'messages' };
    result.sharedMessages++;
    result.sharedBytes += item.bytes;
  }
  result.relation = previous.messages.length === current.messages.length ? 'identical' : 'append';
  return result;
}

export class RequestPrefixHistory {
  private previous?: Snapshot;

  reset() {
    this.previous = undefined;
  }

  attempt(model: Route) {
    let current: Snapshot | undefined;
    return {
      capture(payload: unknown) {
        try {
          current = snapshot(model, payload);
        } catch {
          current = undefined;
        }
      },
      finish: (accepted: boolean) => {
        const comparison = compare(this.previous, current);
        if (accepted) this.previous = current;
        return comparison;
      },
    };
  }
}
