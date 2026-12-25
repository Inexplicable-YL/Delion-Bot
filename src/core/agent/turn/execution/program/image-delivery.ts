import type { ImageContent, TextContent } from '@earendil-works/pi-ai';
import { INLINE_IMAGE_MAX } from '../../../../protocol/chat-input';
interface Row {
  index: number;
  ordinal: number;
  image: ImageContent;
  note?: string;
  cost: number;
}
interface Options {
  supported: boolean;
  perMessage?: number;
  perRequest?: number;
  existing: () => number;
  queued: () => number;
  byteLimit?: number;
}
function bound(value: number | undefined, fallback: number) {
  if (value === undefined || value === Infinity) return fallback;
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(Math.floor(value), fallback));
}
export class ProgramImages {
  private readonly retained: Row[] = [];
  private readonly capacity: number;
  private readonly byteLimit: number;
  private bytes = 0;
  private total = 0;
  private oversized = 0;
  private highWater = 0;
  constructor(private readonly options: Options) {
    this.capacity = options.supported ? bound(options.perMessage, INLINE_IMAGE_MAX) : 0;
    this.byteLimit = bound(options.byteLimit, 32 * 1024 * 1024);
  }
  add(index: number, blocks: readonly ImageContent[], note?: string) {
    this.total += blocks.length;
    if (!this.capacity) return;
    for (const [ordinal, image] of blocks.entries()) {
      const cost = Buffer.byteLength(image.data) + Buffer.byteLength(note ?? '');
      if (cost > this.byteLimit) {
        this.oversized++;
        continue;
      }
      const position = this.retained.findIndex(
        (item) => item.index > index || (item.index === index && item.ordinal > ordinal),
      );
      if (position < 0 && this.retained.length >= this.capacity) continue;
      const item = {
        index,
        ordinal,
        image: { type: image.type, data: image.data, mimeType: image.mimeType },
        note,
        cost,
      };
      this.retained.splice(position < 0 ? this.retained.length : position, 0, item);
      this.bytes += cost;
      while (this.retained.length > this.capacity || this.bytes > this.byteLimit) {
        const last = this.retained.pop();
        if (!last) break;
        this.bytes -= last.cost;
      }
      this.highWater = Math.max(this.highWater, this.bytes);
    }
  }
  private remaining() {
    const limit = this.options.perRequest;
    if (!this.capacity || limit === undefined || limit === Infinity || !this.total)
      return this.capacity;
    const available = bound(limit, Number.MAX_SAFE_INTEGER);
    const history = bound(this.options.existing(), available);
    const pending = bound(this.options.queued(), available);
    return Math.min(this.capacity, Math.max(0, available - history - pending));
  }
  materialize() {
    const limit = this.remaining();
    const selected = this.retained.slice(0, limit);
    const omitted = this.total - selected.length;
    const content: (TextContent | ImageContent)[] = [];
    for (const item of selected) {
      content.push({ ...item.image });
      if (item.note) content.push({ type: 'text', text: '\n' + item.note });
    }
    if (omitted) {
      let reason: string;
      if (!this.options.supported)
        reason = 'Images omitted because the current model does not support image input.';
      else if (!limit)
        reason =
          'Omitted ' +
          omitted +
          ' image(s) because the current request has no remaining image capacity.';
      else if (this.oversized || selected.length < Math.min(limit, this.total))
        reason = 'Omitted ' + omitted + ' image(s) to fit the image size and count limits.';
      else
        reason =
          'Omitted ' +
          omitted +
          ' image(s) after the first ' +
          limit +
          '. A run_code result can include up to ' +
          limit +
          ' images here.';
      content.push({ type: 'text', text: '\n' + reason });
    }
    return {
      content,
      metrics: {
        received: this.total,
        included: selected.length,
        omitted,
        oversized: this.oversized,
        peakBytes: this.highWater,
        bytes: selected.reduce((sum, item) => sum + item.cost, 0),
      },
    };
  }
}
