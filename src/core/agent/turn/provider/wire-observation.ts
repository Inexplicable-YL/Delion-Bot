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
interface ResponseShape {
  tools: number;
  text: number;
  thinking: number;
  finish: boolean;
}
function blocks(value: unknown, shape: ResponseShape) {
  if (typeof value === 'string') {
    shape.text++;
    return;
  }
  if (!Array.isArray(value)) return;
  for (const block of value) {
    if (!record(block)) continue;
    switch (block.type) {
      case 'text':
      case 'output_text':
      case 'refusal':
        shape.text++;
        break;
      case 'reasoning':
      case 'thinking':
      case 'redacted_thinking':
        shape.thinking++;
        break;
      case 'tool_use':
      case 'function_call':
      case 'custom_tool_call':
        shape.tools++;
        break;
      case 'message':
        if (Array.isArray(block.content))
          for (const part of block.content)
            if (record(part) && part.type === 'output_text') shape.text++;
        break;
    }
  }
}
function responseShape(value: unknown, api: Api): ResponseShape | undefined {
  if (!record(value)) return;
  const shape = { tools: 0, text: 0, thinking: 0, finish: false };
  if (api === 'anthropic-messages') {
    blocks(value.content, shape);
    shape.finish = typeof value.stop_reason === 'string';
    return shape;
  }
  if (api === 'openai-completions') {
    if (!Array.isArray(value.choices)) return;
    const choice = value.choices[0];
    if (!record(choice) || !record(choice.message)) return;
    const message = choice.message;
    blocks(message.content, shape);
    if (Array.isArray(message.tool_calls)) shape.tools = message.tool_calls.length;
    if (typeof message.reasoning_content === 'string') shape.thinking++;
    shape.finish = typeof choice.finish_reason === 'string';
    return shape;
  }
  if (api === 'openai-responses' || api === 'openai-codex-responses') {
    blocks(value.output, shape);
    shape.finish = value.status === 'completed' || value.status === 'incomplete';
    return shape;
  }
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
    const response = new WireShape(model.api);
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
      const shape = response.shape;
      const projected = message.content.filter((part) => part.type === 'toolCall').length;
      return {
        events: count,
        shape,
        prefix: relation,
        toolCountMismatch: shape.finish && shape.tools !== projected,
      };
    };
    return { capture, observe, finish };
  }
}

class WireShape {
  readonly shape: ResponseShape = { tools: 0, text: 0, thinking: 0, finish: false };
  private calls = new Set<number>();
  constructor(private api: Api) {}
  observe(event: unknown) {
    if (!record(event) || this.shape.finish) return;
    const shape = this.shape;
    if (this.api === 'openai-completions' && Array.isArray(event.choices)) {
      const first = event.choices[0];
      if (!record(first)) return;
      const part = first.delta;
      if (record(part)) {
        if (typeof part.content === 'string') shape.text = 1;
        if (typeof part.reasoning_content === 'string') shape.thinking = 1;
        if (Array.isArray(part.tool_calls))
          for (const tool of part.tool_calls)
            if (record(tool) && typeof tool.index === 'number' && this.calls.size < 4096)
              this.calls.add(tool.index);
        shape.tools = this.calls.size;
      }
      shape.finish = typeof first.finish_reason === 'string';
      return;
    }
    if (this.api === 'anthropic-messages') {
      if (event.type === 'message_start' && record(event.message))
        blocks(event.message.content, shape);
      if (event.type === 'content_block_start') blocks([event.content_block], shape);
      if (
        event.type === 'message_stop' ||
        (event.type === 'message_delta' &&
          record(event.delta) &&
          typeof event.delta.stop_reason === 'string')
      )
        shape.finish = true;
      return;
    }
    const full = responseShape(event.response ?? event, this.api);
    if (full) Object.assign(shape, full);
  }
}
