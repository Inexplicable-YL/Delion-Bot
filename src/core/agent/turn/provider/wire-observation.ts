import { NativeTranscript } from './wire/transcript';
import { randomUUID } from 'node:crypto';
import { hash } from 'node:crypto';
import type { Api, AssistantMessage, Model } from '@earendil-works/pi-ai';

import {
  compareContextPrefix,
  type ComparableCall,
  type PrefixComparison,
} from './prefix-comparator';
const maxCapture = 512 * 1024;
const maxItems = 8192;
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function projection(payload: unknown) {
  if (!record(payload)) return;
  const body: Record<string, unknown> = {};
  let nodes = 0;
  function visit(value: unknown, depth: number): unknown {
    if (depth > 32 || ++nodes > maxItems) throw new RangeError('Wire profile limit');
    if (typeof value === 'string') return hash('sha256', value);
    if (Array.isArray(value)) return value.map((item) => visit(item, depth + 1));
    if (record(value))
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [
          key === 'cache_control' || key === 'ttl' || key === 'type'
            ? key
            : hash('sha256', key).slice(0, 24),
          visit(item, depth + 1),
        ]),
      );
    return value;
  }
  for (const name of [
    'messages',
    'tools',
    'system',
    'instructions',
    'input',
    'prompt_cache_key',
    'prompt_cache_retention',
  ])
    if (Object.hasOwn(payload, name)) body[name] = visit(payload[name], 0);
  const serialized = JSON.stringify(body);
  if (Buffer.byteLength(serialized) <= maxCapture) return serialized;
}
export class WireHistory {
  private previous?: ComparableCall;
  private generation = 0;
  private endpoint?: string;
  reset() {
    this.previous = undefined;
    this.generation++;
  }
  begin(model: Model<Api>) {
    const endpoint = hash('sha256', model.baseUrl);
    if (this.endpoint !== endpoint) {
      this.reset();
      this.endpoint = endpoint;
    }
    const epoch = this.generation;
    const current: ComparableCall = {
      callId: randomUUID(),
      providerId: model.provider,
      modelId: model.id,
      apiId: model.api,
      captureEpoch: epoch,
    };
    let request: ComparableCall | undefined;
    const response = new NativeTranscript(model.api);
    let count = 0;
    let done = false;
    const capture = (payload: unknown) => {
      if (done) return;
      try {
        const requestJson = projection(payload);
        request = requestJson ? { ...current, requestJson } : undefined;
      } catch {
        request = undefined;
      }
    };
    const observe = (event: unknown) => {
      if (done) return;
      count++;
      response.observe(event);
    };
    const finish = (message: AssistantMessage) => {
      if (done) return;
      done = true;
      let prefix: PrefixComparison | undefined;
      try {
        if (request && epoch === this.generation) {
          prefix = compareContextPrefix(request, this.previous);
          if (message.stopReason !== 'error' && message.stopReason !== 'aborted')
            this.previous = request;
        }
      } catch {
        prefix = undefined;
      }
      const relation = prefix
        ? {
            relation: prefix.relation,
            epochReason: prefix.epochReason,
            firstArea: prefix.firstDifferencePointer?.split('/')[1],
          }
        : undefined;
      if (!count) return relation ? { prefix: relation } : undefined;
      return { events: count, prefix: relation, ...response.finish(message) };
    };
    return { capture, observe, finish };
  }
}
