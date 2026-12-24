import { cacheComparison, observedCache, type InputUsage } from './cache-observations';
import { createHash } from 'node:crypto';
import type { Api, Model } from '@earendil-works/pi-ai';
import {
  buildRequestProfile,
  compareProfiles,
  type RequestProfile,
} from '../context/request-profile';
import type { RequestTrace } from '../context/request-trace';
import type { ResponseSummary } from '../context/request-response';
import { normalizeUsage } from '../context/usage-normalize';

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
  const config = record(body.config) ? body.config : body;
  const tools = fingerprint([
    markers.section(body.tools ?? config.tools, 'tools', 'tools'),
    body.tool_choice,
    config.toolConfig,
  ]);
  const system = fingerprint([
    markers.section(body.system, 'system', 'system'),
    body.instructions,
    config.systemInstruction,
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
  private previousProfile?: RequestProfile;
  private previousUsage?: ReturnType<typeof observedCache>;

  constructor(private readonly trace?: RequestTrace) {}

  reset() {
    this.previous = undefined;
    this.previousProfile = undefined;
    this.previousUsage = undefined;
  }

  attempt(model: Route) {
    let current: Snapshot | undefined;
    let currentProfile: RequestProfile | undefined;
    const startedAt = Date.now();
    const trace = this.trace;
    return {
      capture(payload: unknown) {
        try {
          current = snapshot(model, payload);
          currentProfile = trace ? buildRequestProfile(model, payload) : undefined;
        } catch {
          current = undefined;
          currentProfile = undefined;
        }
      },
      finish: (accepted: boolean, usage?: InputUsage, response?: ResponseSummary) => {
        const comparison = compare(this.previous, current);
        if (currentProfile && trace) {
          const diff = compareProfiles(this.previousProfile, currentProfile);
          const normalized = usage ? normalizeUsage(usage) : undefined;
          trace.record({
            timestamp: startedAt,
            elapsedMs: Date.now() - startedAt,
            accepted,
            model: {
              provider: model.provider,
              api: model.api,
              id: model.id,
              ...(model.baseUrl && { baseUrl: model.baseUrl }),
            },
            profile: currentProfile,
            diff,
            ...(normalized && {
              usage: {
                input: normalized.input,
                output: normalized.output,
                cacheRead: normalized.cacheRead,
                cacheWrite: normalized.cacheWrite,
                promptTokens: normalized.promptTokens,
                contextTokens: normalized.contextTokens,
                anomalies: normalized.anomalies,
                invalid: !normalized.valid,
                ...(normalized.cost && { cost: normalized.cost }),
              },
            }),
            ...(response && { response }),
          });
        }
        if (!accepted) return comparison;
        const observed = current ? observedCache(usage) : undefined;
        const reuse = cacheComparison(
          current && this.previous?.route === current.route ? this.previousUsage : undefined,
          observed,
        );
        this.previous = current;
        this.previousProfile = currentProfile;
        this.previousUsage = observed;
        return reuse ? { ...comparison, reuse } : comparison;
      },
    };
  }
}
