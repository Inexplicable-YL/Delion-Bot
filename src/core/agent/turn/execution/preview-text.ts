export interface Slice {
  text: string;
  bytes: number;
  shortened: boolean;
}
function prefix(text: string, bytes: number, reverse: boolean) {
  let low = 0;
  let high = Math.min(bytes, text.length);
  while (low < high) {
    const size = Math.ceil((high + low) / 2);
    const piece = reverse ? text.slice(-size) : text.slice(0, size);
    if (Buffer.byteLength(JSON.stringify(piece)) - 2 <= bytes) low = size;
    else high = size - 1;
  }
  if (!low) return '';
  return reverse
    ? text.slice(-low).replace(/^[\uDC00-\uDFFF]/, '')
    : text.slice(0, low).replace(/[\uD800-\uDBFF]$/, '');
}
export function quotedPreview(value: string, budget: number): Slice | undefined {
  if (budget < 2) return;
  if (value.length <= budget) {
    const exact = JSON.stringify(value);
    const bytes = Buffer.byteLength(exact);
    if (bytes <= budget) return { text: exact, bytes, shortened: false };
  }
  const marker = ' [omitted] ';
  if (budget < marker.length + 4) return;
  const room = budget - marker.length - 2;
  const head = prefix(value, Math.ceil(room * 0.6), false);
  const tail = prefix(value, room + 2 - Buffer.byteLength(JSON.stringify(head)), true);
  const text = JSON.stringify(head + marker + tail);
  const bytes = Buffer.byteLength(text);
  if (bytes <= budget) return { text, bytes, shortened: true };
}
export function leadingBytes(text: string, budget: number) {
  if (budget <= 0) return '';
  const bytes = Buffer.from(text.slice(0, budget + 1));
  let end = Math.min(budget, bytes.length);
  while (end > 0 && end < bytes.length && (bytes[end]! & 192) === 128) end--;
  return bytes.toString('utf8', 0, end);
}
export function scalarPreview(value: unknown, budget: number): Slice | undefined {
  if (typeof value === 'string') return quotedPreview(value, budget);
  if (typeof value === 'number' && !Number.isFinite(value)) return;
  if (value !== null && typeof value !== 'number' && typeof value !== 'boolean') return;
  const text = JSON.stringify(value);
  if (text.length > budget) return;
  return { text, bytes: text.length, shortened: false };
}
