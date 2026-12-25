import type { AssistantMessage, ToolCall } from '@earendil-works/pi-ai';
import { OutputError, type OutputPolicy } from './output';
import { contentList, envelope, stringField, optionalText } from './output-frame';
import { validateToolArguments } from './value';
type Content = AssistantMessage['content'][number];
class ByteMeter {
  private prior = '';
  private bytes = 0;
  measure(text: string) {
    if (this.prior === text) return this.bytes;
    let start = 0;
    if (this.prior.length && text.length >= this.prior.length && text.startsWith(this.prior))
      start = this.prior.length;
    let count = start ? this.bytes : 0;
    if (start && /[\ud800-\udbff]/.test(text[start - 1]!)) {
      start--;
      count -= 3;
    }
    this.prior = text;
    this.bytes = count + Buffer.byteLength(text.slice(start));
    return this.bytes;
  }
}
export class OutputSnapshot {
  private readonly sizes = new Map<number, ByteMeter>();
  private visits = 0;
  private copied = 0;
  private peak = 0;
  private maximum = 0;
  private redacted = 0;
  private priorBlocks = 0;
  private readonly redactions = new Set<number>();
  private readonly confirmed = new Map<number, { id: string; name: string }>();
  constructor(private readonly policy: OutputPolicy) {}
  get stats() {
    return {
      peakBytes: this.peak,
      maxBlocks: this.maximum,
      redactedBlocks: this.redacted,
      snapshotBytes: this.copied,
      blockVisits: this.visits,
    };
  }
  private account(bytes: number) {
    this.copied += bytes;
    if (this.copied > Math.max(128 * 1024 * 1024, 16 * this.policy.maxBytes))
      throw new OutputError('snapshot_limit');
  }
  call(input: ToolCall, final: boolean) {
    const { maxArgumentBytes } = this.policy;
    const check = validateToolArguments(input.arguments, { bytes: maxArgumentBytes });
    if (!check.valid)
      throw new OutputError(check.issue === 'bytes' ? 'argument_limit' : 'invalid_arguments');
    this.account(check.bytes);
    const id = stringField(input.id, 2048);
    const name = stringField(input.name, 2048);
    if ((final && (!id || !name)) || /\p{Cc}/u.test(id + name))
      throw new OutputError('invalid_identity');
    const value: ToolCall = {
      type: 'toolCall',
      id,
      name,
      arguments: structuredClone(input.arguments),
    };
    if (input.namespace !== undefined) value.namespace = stringField(input.namespace, 2048);
    if (input.argumentsError !== undefined)
      value.argumentsError = stringField(input.argumentsError, maxArgumentBytes);
    if (input.thoughtSignature !== undefined)
      value.thoughtSignature = stringField(input.thoughtSignature, this.policy.maxBytes);
    const bytes =
      check.bytes +
      Buffer.byteLength(id) +
      Buffer.byteLength(name) +
      Buffer.byteLength(value.namespace ?? '') +
      Buffer.byteLength(value.argumentsError ?? '') +
      Buffer.byteLength(value.thoughtSignature ?? '');
    if (bytes > this.policy.maxBytes) throw new OutputError('output_limit');
    return { value, bytes };
  }
  private block(part: Content, index: number, final: boolean): { value: Content; bytes: number } {
    if (this.confirmed.has(index) && part.type !== 'toolCall')
      throw new OutputError('changed_identity');
    if (part.type === 'toolCall') {
      const call = this.call(part, final);
      const previous = this.confirmed.get(index);
      if (previous && (previous.id !== call.value.id || previous.name !== call.value.name))
        throw new OutputError('changed_identity');
      return call;
    }
    if (part.type !== 'text' && part.type !== 'thinking') throw new OutputError('invalid_content');
    const meter = this.sizes.get(index) ?? new ByteMeter();
    this.sizes.set(index, meter);
    if (part.type === 'text') {
      const text = stringField(part.text, this.policy.maxBytes);
      const signature = optionalText(part.textSignature, this.policy.maxBytes);
      return {
        value: { type: 'text', text, ...(signature !== undefined && { textSignature: signature }) },
        bytes: meter.measure(text) + Buffer.byteLength(signature ?? ''),
      };
    }
    if (part.redacted !== undefined && typeof part.redacted !== 'boolean')
      throw new OutputError('invalid_content');
    if (part.redacted && !this.redactions.has(index)) {
      this.redactions.add(index);
      this.redacted++;
    }
    const hidden = this.redactions.has(index);
    const raw = stringField(part.thinking, this.policy.maxBytes);
    const signature = optionalText(part.thinkingSignature, this.policy.maxBytes);
    return {
      value: {
        type: 'thinking',
        thinking: hidden ? '' : raw,
        ...(hidden && { redacted: true }),
        ...(signature !== undefined && { thinkingSignature: signature }),
      },
      bytes: meter.measure(raw) + Buffer.byteLength(signature ?? ''),
    };
  }
  hidden(index: number) {
    return this.redactions.has(index);
  }
  closeCall(index: number, call: ToolCall) {
    this.confirmed.set(index, { id: call.id, name: call.name });
  }
  message(input: AssistantMessage, final: boolean) {
    const result = envelope(input, final);
    contentList(input.content, this.policy.maxBlocks);
    this.visits += input.content.length;
    if (this.visits > 8_000_000) throw new OutputError('snapshot_limit');
    let bytes = 0;
    let calls = 0;
    const seen = new Set<string>();
    for (const [position, part] of input.content.entries()) {
      const item = this.block(part, position, final);
      bytes += item.bytes;
      if (bytes > this.policy.maxBytes) throw new OutputError('output_limit');
      if (item.value.type === 'toolCall') {
        if (++calls > this.policy.maxCalls) throw new OutputError('block_limit');
        const id = item.value.id;
        if (id && seen.has(id)) throw new OutputError('duplicate_identity');
        if (id) seen.add(id);
      }
      result.content.push(item.value);
    }
    if (input.content.length < this.priorBlocks)
      for (const index of this.sizes.keys())
        if (index >= input.content.length) this.sizes.delete(index);
    this.priorBlocks = input.content.length;
    this.maximum = Math.max(this.maximum, this.priorBlocks);
    this.peak = Math.max(this.peak, bytes);
    return result;
  }
}
