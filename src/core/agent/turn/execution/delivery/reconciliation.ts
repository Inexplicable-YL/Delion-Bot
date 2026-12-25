import type { AssistantMessage, AssistantMessageEvent } from '@earendil-works/pi-ai';
import { ClosedEvidence, DeltaEvidence, type Comparison } from './digest';
type Area = 'text' | 'thinking' | 'toolCall';
interface Block {
  area: Area;
  stream: DeltaEvidence;
  end?: ClosedEvidence;
  closed: boolean;
  hidden: boolean;
}
function area(event: Extract<AssistantMessageEvent, { contentIndex: number }>): Area {
  switch (event.type) {
    case 'text_start':
    case 'text_end':
    case 'text_delta':
      return 'text';
    case 'thinking_start':
    case 'thinking_delta':
    case 'thinking_end':
      return 'thinking';
    default:
      return 'toolCall';
  }
}
function comparison() {
  return { equal: 0, longer: 0, shorter: 0, changed: 0, not_observed: 0 };
}
function changed(result: Comparison) {
  return result !== 'equal' && result !== 'not_observed';
}
class DeliveryArea {
  private deltas = comparison();
  private endings = comparison();
  private observed = 0;
  private missing = 0;
  private changed = 0;
  private complete = 0;
  private finalOnly = 0;
  private closed = 0;
  private suppressed = 0;
  private streamed = 0;
  private delivered = 0;
  private pieces = 0;
  private joins = 0;
  private empty = 0;
  private oversize = 0;
  project(block: Block | undefined, final: string | undefined, available: boolean, check: boolean) {
    if (available) this.complete++;
    if (final !== undefined) this.delivered += Buffer.byteLength(final);
    if (!block) {
      this.finalOnly++;
      return;
    }
    this.observed++;
    if (block.closed) this.closed++;
    if (block.hidden) {
      this.suppressed++;
      return;
    }
    block.stream.seal();
    const stats = block.stream.snapshot();
    this.streamed += stats.bytes;
    this.pieces += stats.pieces;
    this.joins += stats.joinedSurrogates;
    this.empty += stats.empty;
    if (!available) {
      this.missing++;
      return;
    }
    if (final === undefined) return;
    if (!check) {
      this.oversize++;
      return;
    }
    const deltas = block.stream.compare(final);
    const end = block.end?.compare(final) ?? 'not_observed';
    this.deltas[deltas]++;
    this.endings[end]++;
    if (changed(deltas) || changed(end)) this.changed++;
  }
  snapshot() {
    return {
      observed: this.observed,
      closed: this.closed,
      final: this.complete,
      missing: this.missing,
      changed: this.changed,
      terminalOnly: this.finalOnly,
      hidden: this.suppressed,
      skipped: this.oversize,
      streamedBytes: this.streamed,
      terminalBytes: this.delivered,
      pieces: this.pieces,
      empty: this.empty,
      joinedSurrogates: this.joins,
      deltas: { ...this.deltas },
      endings: { ...this.endings },
    };
  }
}
export class DeliveryComparison {
  private readonly blocks = new Map<number, Block>();
  private readonly areas = {
    text: new DeliveryArea(),
    thinking: new DeliveryArea(),
    toolCall: new DeliveryArea(),
  };
  private converted = 0;
  private sealed = false;
  private remaining: number;
  private endedBy?: 'event' | 'result';
  private truncated = false;
  private partial = false;
  constructor(maxBytes: number) {
    this.remaining = Math.max(0, Math.min(maxBytes, 64 * 1024 * 1024));
  }
  observe(event: AssistantMessageEvent, hidden: boolean) {
    if (this.sealed) return;
    if (event.type === 'done' || event.type === 'error') {
      this.finish(event.type === 'done' ? event.message : event.error, 'event');
      return;
    }
    if (event.type === 'start') return;
    const index = event.contentIndex;
    const block: Block = this.blocks.get(index) ?? {
      area: area(event),
      stream: new DeltaEvidence(),
      closed: false,
      hidden: false,
    };
    this.blocks.set(index, block);
    block.hidden ||= hidden;
    if ('delta' in event) {
      if (!block.hidden && !block.closed) block.stream.append(event.delta);
      return;
    }
    if (
      event.type === 'toolcall_end' ||
      event.type === 'text_end' ||
      event.type === 'thinking_end'
    ) {
      block.closed = true;
      block.stream.seal();
      if (event.type !== 'toolcall_end' && !block.hidden && this.reserve(event.content))
        block.end = new ClosedEvidence(event.content);
    }
  }
  private reserve(value: string) {
    if (value.length > this.remaining) return false;
    const bytes = Buffer.byteLength(value);
    if (bytes > this.remaining) return false;
    this.remaining -= bytes;
    return true;
  }
  finish(message: AssistantMessage, via: 'event' | 'result') {
    if (this.sealed) return;
    this.sealed = true;
    this.endedBy = via;
    this.partial = message.stopReason === 'error' || message.stopReason === 'aborted';
    this.truncated = message.stopReason === 'length';
    for (const [index, item] of message.content.entries()) {
      const block = this.blocks.get(index);
      this.blocks.delete(index);
      const kind = item.type;
      if (block && block.area !== kind) {
        this.converted++;
        this.areas[block.area].project(block, undefined, false, false);
      }
      const matched = block?.area === kind ? block : undefined;
      if (kind === 'toolCall') {
        this.areas.toolCall.project(matched, undefined, true, false);
        continue;
      }
      if (kind !== 'text' && kind !== 'thinking') continue;
      const value = kind === 'text' ? item.text : item.thinking;
      const hidden = kind === 'thinking' && (item.redacted || matched?.hidden);
      this.areas[kind].project(
        matched,
        hidden ? undefined : value,
        true,
        !hidden && this.reserve(value),
      );
    }
    for (const block of this.blocks.values())
      this.areas[block.area].project(block, undefined, false, false);
    this.blocks.clear();
  }
  snapshot() {
    const text = this.areas.text.snapshot();
    const reasoning = this.areas.thinking.snapshot();
    const calls = this.areas.toolCall.snapshot();
    const mismatches =
      text.changed + text.missing + reasoning.changed + reasoning.missing + calls.missing;
    return {
      terminal: this.sealed,
      via: this.endedBy,
      partial: this.partial,
      truncated: this.truncated,
      open: this.blocks.size,
      converted: this.converted,
      mismatches,
      text,
      reasoning,
      calls,
    };
  }
}
