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
}
export type OutputViolation =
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
interface OutputPolicy {
  maxBlocks: number;
  maxArgumentBytes: number;
  maxBytes: number;
  maxCalls: number;
}
const defaults: OutputPolicy = {
  maxBlocks: 8192,
  maxArgumentBytes: 16 * 1024 * 1024,
  maxBytes: 64 * 1024 * 1024,
  maxCalls: 1024,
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
  private terminal = false;
  private policy: OutputPolicy;
  constructor(options: Partial<OutputPolicy> = {}) {
    this.policy = { ...defaults, ...options };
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
    const block = { kind, bytes: 0, events: 0, closed: false };
    this.blocks.set(index, block);
    return block as Block;
  }
  accept(event: AssistantMessageEvent) {
    if (this.terminal) throw new OutputError('invalid_sequence');
    if (event.type === 'done') {
      this.finish(event.message);
      return;
    }
    if (event.type === 'error') {
      this.terminal = true;
      return;
    }
    if (event.type === 'start') return;
    const { contentIndex: index } = event;
    const block = this.block(index, kindOf(event));
    block.events++;
    if ('delta' in event) {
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
      block.id = call.id;
      block.name = call.name;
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
    if (message.stopReason === 'error' || message.stopReason === 'aborted') return;
    if (!Array.isArray(message.content) || message.content.length > this.policy.maxBlocks)
      throw new OutputError('block_limit');
    const seen = new Set<string>();
    let bytes = 0;
    for (const part of message.content) {
      switch (part.type) {
        case 'toolCall': {
          const digest = argumentDigest(part, this.policy.maxArgumentBytes);
          if (seen.has(part.id)) throw new OutputError('duplicate_identity');
          seen.add(part.id);
          if (seen.size > this.policy.maxCalls) throw new OutputError('block_limit');
          const index = this.calls.get(part.id);
          const prior = index === undefined ? undefined : this.blocks.get(index);
          if (prior && prior.name !== part.name) throw new OutputError('changed_identity');
          if (prior?.digest && prior.digest !== digest) throw new OutputError('changed_arguments');
          bytes += Buffer.byteLength(JSON.stringify(part.arguments));
          break;
        }
        case 'text':
          bytes += Buffer.byteLength(part.text);
          break;
        case 'thinking':
          bytes += Buffer.byteLength(part.thinking);
          break;
        default:
          throw new OutputError('invalid_sequence');
      }
      if (bytes > this.policy.maxBytes) throw new OutputError('output_limit');
    }
    if (message.stopReason !== 'length')
      for (const id of this.calls.keys())
        if (!seen.has(id)) throw new OutputError('changed_identity');
  }
}
