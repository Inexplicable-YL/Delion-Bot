import { createHash } from 'node:crypto';
import type { AssistantMessage, AssistantMessageEvent, ToolCall } from '@earendil-works/pi-ai';
import { validateToolArguments } from './value';

type Kind = 'text' | 'thinking' | 'toolcall';
interface Block {
  kind: Kind;
  bytes: number;
  events: number;
  closed: boolean;
  id?: string;
  name?: string;
  digest?: string;
  namespace?: string;
  argumentError?: string;
}
export type OutputViolation =
  | 'invalid_frame'
  | 'invalid_metadata'
  | 'invalid_usage'
  | 'invalid_content'
  | 'snapshot_limit'
  | 'invalid_position'
  | 'block_limit'
  | 'invalid_sequence'
  | 'invalid_identity'
  | 'duplicate_identity'
  | 'invalid_arguments'
  | 'argument_limit'
  | 'output_limit'
  | 'changed_identity'
  | 'changed_arguments';
export class OutputError extends Error {
  constructor(readonly violation: OutputViolation) {
    super('Invalid model output: ' + violation);
    this.name = 'OutputError';
  }
}
export interface OutputPolicy {
  maxBlocks: number;
  maxArgumentBytes: number;
  maxBytes: number;
  maxCalls: number;
  maxEvents: number;
}
export const outputDefaults: OutputPolicy = {
  maxBlocks: 8192,
  maxArgumentBytes: 16 * 1024 * 1024,
  maxBytes: 64 * 1024 * 1024,
  maxCalls: 1024,
  maxEvents: 1_000_000,
};
function identity(value: string) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 2048 &&
    !Array.from(value).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) &&
    value.trim() === value
  );
}
function kindOf(event: Extract<AssistantMessageEvent, { contentIndex: number }>): Kind {
  switch (event.type) {
    case 'text_start':
    case 'text_delta':
    case 'text_end':
      return 'text';
    case 'thinking_start':
    case 'thinking_delta':
    case 'thinking_end':
      return 'thinking';
    default:
      return 'toolcall';
  }
}
function argumentDigest(call: ToolCall, limit: number) {
  if (!identity(call.id) || !identity(call.name)) throw new OutputError('invalid_identity');
  const verdict = validateToolArguments(call.arguments, { bytes: limit });
  if (!verdict.valid)
    throw new OutputError(verdict.issue === 'bytes' ? 'argument_limit' : 'invalid_arguments');
  return createHash('sha256').update(JSON.stringify(call.arguments)).digest('hex');
}
export class OutputBoundary {
  private blocks = new Map<number, Block>();
  private calls = new Map<string, number>();
  private total = 0;
  private events = 0;
  private started = false;
  private openedCalls = 0;
  private terminal = false;
  private policy: OutputPolicy;
  constructor(options: Partial<OutputPolicy> = {}) {
    this.policy = { ...outputDefaults, ...options };
  }
  private charge(bytes: number) {
    this.total += bytes;
    if (this.total > this.policy.maxBytes) throw new OutputError('output_limit');
  }
  private block(index: number, kind: Kind) {
    if (!Number.isSafeInteger(index) || index < 0) throw new OutputError('invalid_position');
    if (index >= this.policy.maxBlocks) throw new OutputError('block_limit');
    const prior = this.blocks.get(index);
    if (prior) {
      if (prior.kind !== kind || prior.closed) throw new OutputError('invalid_sequence');
      return prior;
    }
    if (kind === 'toolcall' && ++this.openedCalls > this.policy.maxCalls)
      throw new OutputError('block_limit');
    const block = { kind, bytes: 0, events: 0, closed: false };
    this.blocks.set(index, block);
    return block as Block;
  }
  checkPartial(event: Extract<AssistantMessageEvent, { partial: AssistantMessage }>) {
    const { content } = event.partial;
    if (!Array.isArray(content) || content.length > this.policy.maxBlocks)
      throw new OutputError('block_limit');
    if (event.type === 'start') {
      this.inspect(event.partial, false);
      return;
    }
    const current = content[event.contentIndex];
    if (!current) return;
    const kind = kindOf(event);
    if ((current.type === 'toolCall' ? 'toolcall' : current.type) !== kind)
      throw new OutputError('invalid_sequence');
    if (current.type === 'text' || current.type === 'thinking') {
      const value = current.type === 'text' ? current.text : current.thinking;
      if (typeof value !== 'string') throw new OutputError('invalid_sequence');
      if (value.length > this.policy.maxBytes) throw new OutputError('output_limit');
    }
  }
  accept(event: AssistantMessageEvent) {
    if (++this.events > this.policy.maxEvents) throw new OutputError('output_limit');
    if (this.terminal) throw new OutputError('invalid_sequence');
    if (event.type === 'done') {
      if (event.message.stopReason !== event.reason) throw new OutputError('invalid_sequence');
      this.finish(event.message);
      return;
    }
    if (event.type === 'error') {
      if (event.error.stopReason !== event.reason) throw new OutputError('invalid_sequence');
      this.finish(event.error);
      return;
    }
    if (event.type === 'start') {
      if (this.started || this.blocks.size) throw new OutputError('invalid_sequence');
      this.started = true;
      return;
    }
    const { contentIndex: index } = event;
    const block = this.block(index, kindOf(event));
    block.events++;
    if ('delta' in event) {
      if (typeof event.delta !== 'string') throw new OutputError('invalid_sequence');
      const size = Buffer.byteLength(event.delta);
      block.bytes += size;
      this.charge(size);
      if (block.kind === 'toolcall' && block.bytes > this.policy.maxArgumentBytes)
        throw new OutputError('argument_limit');
      return;
    }
    if (event.type === 'toolcall_end') {
      const call = event.toolCall;
      if (this.calls.has(call.id)) throw new OutputError('duplicate_identity');
      if (this.calls.size >= this.policy.maxCalls) throw new OutputError('block_limit');
      block.digest = argumentDigest(call, this.policy.maxArgumentBytes);
      this.charge(Math.max(0, Buffer.byteLength(JSON.stringify(call.arguments)) - block.bytes));
      block.id = call.id;
      block.name = call.name;
      block.namespace = call.namespace;
      block.argumentError = call.argumentsError;
      this.calls.set(call.id, index);
      block.closed = true;
    } else if ('content' in event) {
      const size = Buffer.byteLength(event.content);
      this.charge(Math.max(0, size - block.bytes));
      block.closed = true;
    } else if (block.events !== 1) throw new OutputError('invalid_sequence');
  }
  finish(message: AssistantMessage) {
    if (this.terminal) throw new OutputError('invalid_sequence');
    this.terminal = true;
    this.inspect(message, message.stopReason !== 'error' && message.stopReason !== 'aborted');
  }
  private inspect(message: AssistantMessage, complete: boolean) {
    if (!Array.isArray(message.content) || message.content.length > this.policy.maxBlocks)
      throw new OutputError('block_limit');
    const seen = new Set<string>();
    let bytes = 0;
    for (const [position, part] of message.content.entries()) {
      if (!part) throw new OutputError('invalid_sequence');
      const slot = this.blocks.get(position);
      if (complete && slot?.id && (part.type !== 'toolCall' || slot.id !== part.id))
        throw new OutputError('changed_identity');
      if (complete && slot && slot.kind !== 'toolcall' && part.type !== slot.kind)
        throw new OutputError('invalid_sequence');
      switch (part.type) {
        case 'toolCall': {
          const digest = argumentDigest(part, this.policy.maxArgumentBytes);
          if (seen.has(part.id)) throw new OutputError('duplicate_identity');
          seen.add(part.id);
          if (seen.size > this.policy.maxCalls) throw new OutputError('block_limit');
          const index = this.calls.get(part.id);
          if (
            complete &&
            ((index !== undefined && index !== position) || (slot && slot.kind !== 'toolcall'))
          )
            throw new OutputError('changed_identity');
          const prior = index === undefined ? undefined : this.blocks.get(index);
          if (prior && (prior.name !== part.name || prior.namespace !== part.namespace))
            throw new OutputError('changed_identity');
          if (
            prior?.digest &&
            (prior.digest !== digest || prior.argumentError !== part.argumentsError)
          )
            throw new OutputError('changed_arguments');
          bytes += Buffer.byteLength(JSON.stringify(part.arguments));
          break;
        }
        case 'text':
          if (typeof part.text !== 'string') throw new OutputError('invalid_sequence');
          bytes += Buffer.byteLength(part.text);
          break;
        case 'thinking':
          if (typeof part.thinking !== 'string') throw new OutputError('invalid_sequence');
          bytes += Buffer.byteLength(part.thinking);
          break;
        default:
          throw new OutputError('invalid_sequence');
      }
      if (bytes > this.policy.maxBytes) throw new OutputError('output_limit');
    }
    if (complete && message.stopReason !== 'length')
      for (const id of this.calls.keys())
        if (!seen.has(id)) throw new OutputError('changed_identity');
  }
}
