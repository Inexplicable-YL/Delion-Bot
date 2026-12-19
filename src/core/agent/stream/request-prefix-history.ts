import { cacheComparison, observedCache, type InputUsage } from './cache-observations';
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
  cachePolicy: string;
  cachePositions: string;
};

export type PrefixComparison = {
  relation: 'initial' | 'route_change' | 'identical' | 'append' | 'diverged' | 'unavailable';
  area?: Area;
  cache?: 'relocated' | 'policy_change';
  firstChangedMessage?: number;
  change?: 'removed' | 'replaced';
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

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

class CacheMarkers {
  private readonly policy: string[] = [];
  private readonly positions: string[] = [];

  block(value: unknown, area: Area, position: string) {
    if (!record(value) || !Object.hasOwn(value, 'cache_control')) return value;
    const { cache_control: control, ...content } = value;
    if (control !== undefined) {
      const marker = record(control)
        ? Object.keys(control)
            .sort()
            .map((key) => [key, control[key]])
        : control;
      const id = fingerprint([area, marker]).digest;
      this.policy.push(id);
      this.positions.push(position + ':' + id);
    }
    return content;
  }

  section(value: unknown, area: Area, path: string) {
    if (!Array.isArray(value)) return value;
    return value.map((block, index) => this.block(block, area, path + '/' + index));
  }

  message(value: unknown, index: number) {
    const root = this.block(value, 'messages', String(index));
    if (!record(root) || !Array.isArray(root.content)) return fingerprint(root);
    return fingerprint({
      ...root,
      content: this.section(root.content, 'messages', index + '/content'),
    });
  }

  snapshot(rootControl: unknown) {
    return {
      cachePolicy: fingerprint([rootControl, this.policy.sort()]).digest,
      cachePositions: fingerprint(this.positions).digest,
    };
  }
}

function snapshot(model: Route, body: unknown): Snapshot | undefined {
  if (!record(body)) return;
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
  const markers = new CacheMarkers();
  const tools = fingerprint([
    markers.section(body.tools, 'tools', 'tools'),
    body.tool_choice,
    body.toolConfig,
  ]);
  const system = fingerprint([
    markers.section(body.system, 'system', 'system'),
    body.instructions,
    body.systemInstruction,
  ]);
  return {
    route,
    tools,
    system,
    messages: messages.map((message, index) => markers.message(message, index)),
    ...markers.snapshot(body.cache_control),
  };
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
  if (previous.cachePolicy !== current.cachePolicy) result.cache = 'policy_change';
  else if (previous.cachePositions !== current.cachePositions) result.cache = 'relocated';
  for (const area of ['tools', 'system'] as const) {
    if (previous[area].digest !== current[area].digest)
      return { ...result, relation: 'diverged', area };
  }
  for (const [index, item] of previous.messages.entries()) {
    if (item.digest !== current.messages[index]?.digest)
      return {
        ...result,
        relation: 'diverged',
        area: 'messages',
        firstChangedMessage: index,
        change: index < current.messages.length ? 'replaced' : 'removed',
      };
    result.sharedMessages++;
    result.sharedBytes += item.bytes;
  }
  result.relation = previous.messages.length === current.messages.length ? 'identical' : 'append';
  return result;
}

export class RequestPrefixHistory {
  private previous?: Snapshot;
  private previousUsage?: ReturnType<typeof observedCache>;

  reset() {
    this.previous = undefined;
    this.previousUsage = undefined;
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
      finish: (accepted: boolean, usage?: InputUsage) => {
        const comparison = compare(this.previous, current);
        if (!accepted) return comparison;
        const observed = current ? observedCache(usage) : undefined;
        const reuse = cacheComparison(
          current && this.previous?.route === current.route ? this.previousUsage : undefined,
          observed,
        );
        this.previous = current;
        this.previousUsage = observed;
        return reuse ? { ...comparison, reuse } : comparison;
      },
    };
  }
}
