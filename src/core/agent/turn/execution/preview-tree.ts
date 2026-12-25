import { objectNode } from '../assembly/schema-cost';
import { arraySelection, fieldSelection, priority, failed } from './preview-selection';
import { scalarPreview, type Slice } from './preview-text';
interface Part extends Slice {
  position: number;
}
const marker = '"[omitted]"';
function join(parts: Part[], object: boolean, shortened: boolean): Slice {
  const text =
    (object ? '{' : '[') + parts.map((part) => part.text).join(',') + (object ? '}' : ']');
  return {
    text,
    bytes: Buffer.byteLength(text),
    shortened: shortened || parts.some((part) => part.shortened),
  };
}
function omitted(count: number, position: number): Part {
  const text = JSON.stringify('[' + count + ' omitted]');
  return { position, text, bytes: text.length, shortened: true };
}
export class PreviewTree {
  private nodes = 24000;
  private scans = 160000;
  render(value: unknown, limit: number, depth = 0): Slice | undefined {
    if (limit < 1 || --this.nodes < 0 || depth > 16) return;
    if (Array.isArray(value)) return this.array(value, limit, depth);
    if (objectNode(value)) return this.object(value, limit, depth);
    return scalarPreview(value, limit);
  }
  private array(items: unknown[], limit: number, depth: number): Slice | undefined {
    if (!items.length) return limit >= 2 ? join([], false, false) : undefined;
    const max = Math.max(1, Math.min(256, Math.floor((limit - 2) / 120)));
    const scans = Math.min(this.scans, items.length, 100000);
    if (scans <= 0) return;
    this.scans -= scans;
    let selected = arraySelection(items, max, scans);
    if (!selected.length) return;
    const parts: Part[] = [];
    let room = limit - 2;
    let cursor = 0;
    const reserve = Math.ceil(Math.log10(items.length + 1)) + 14;
    const sparse = selected.length !== items.length;
    const allowance = sparse ? reserve * (selected.length + 1) : 0;
    if (allowance >= room) {
      const important = selected.find((index) => failed(items[index]));
      selected = [important ?? selected[0]!];
    }
    for (const [offset, index] of selected.entries()) {
      if (index > cursor) {
        const gap = omitted(index - cursor, cursor);
        parts.push(gap);
        room -= gap.bytes + 1;
      }
      const left = selected.length - offset;
      const after = items.length - index - 1;
      const gaps = Math.min(left, Math.max(0, after - (left - 1)));
      const available = Math.floor((room - (left - 1) - reserve * gaps) / left);
      const value = this.render(items[index], available, depth + 1);
      if (!value) {
        cursor = index;
        break;
      }
      parts.push({ ...value, position: index });
      room -= value.bytes + 1;
      cursor = index + 1;
    }
    if (!parts.some((part) => part.position < items.length && selected.includes(part.position)))
      return;
    if (cursor < items.length) parts.push(omitted(items.length - cursor, cursor));
    const result = join(parts, false, sparse);
    if (result.bytes <= limit) return result;
  }
  private object(data: Record<string, unknown>, limit: number, depth: number): Slice | undefined {
    const max = Math.min(128, Math.max(1, Math.floor(limit / 7)));
    const { fields, count } = fieldSelection(data, max);
    if (!count && limit >= 2) return join([], true, false);
    if (limit < 6 || !fields.length) return;
    const plans = fields.map((key) => {
      const label = JSON.stringify(key) + ':';
      const value = data[key];
      const tier = priority(key);
      const weight = tier === 1 || key === 'results' ? 4 : tier === 0 || tier === 2 ? 2 : 1;
      return { label, value, key, tier, weight, bytes: Buffer.byteLength(label) };
    });
    let room = limit - 2;
    let remaining = plans.reduce((total, entry) => total + entry.weight, 0);
    const parts: Part[] = [];
    for (const [position, entry] of plans.entries()) {
      const { label, value, bytes, tier, weight } = entry;
      const share = Math.floor((room * weight) / remaining);
      remaining -= weight;
      const available = room - bytes - (parts.length ? 1 : 0);
      if (available < 1) continue;
      const floor = tier === 0 ? 32 : tier === 1 ? 64 : 24;
      const cap = remaining ? Math.min(available, Math.max(floor, share - bytes)) : available;
      let preview = this.render(value, cap, depth + 1);
      if (!preview && cap >= marker.length)
        preview = { text: marker, bytes: marker.length, shortened: true };
      if (!preview) continue;
      room -= bytes + preview.bytes + (parts.length ? 1 : 0);
      parts.push({
        ...preview,
        text: label + preview.text,
        bytes: bytes + preview.bytes,
        position,
      });
    }
    if (!parts.length) return;
    const result = join(parts, true, parts.length !== count);
    if (result.bytes <= limit) return result;
  }
}
