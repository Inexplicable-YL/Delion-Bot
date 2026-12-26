import { data, field, at, list, text, type WireObject } from './records';
type Patch = { row: number; message: WireObject; content: unknown[] };
function plain(record: unknown): record is WireObject {
  if (!data(record)) return false;
  for (const key of Reflect.ownKeys(record)) {
    const descriptor = Object.getOwnPropertyDescriptor(record, key);
    if (!descriptor || !('value' in descriptor)) return false;
  }
  return true;
}
function ownedBlocks(content: readonly unknown[]) {
  const elements: WireObject[] = [];
  for (let i = 0; i < content.length; i++) {
    const value = at(content, i);
    if (!plain(value) || field(value, 'cache_control') !== undefined) return;
    elements.push(value);
  }
  return elements;
}
function requested(message: unknown) {
  if (text(message, 'role') !== 'assistant') return;
  const content = list(message, 'content');
  if (!content || content.length > 2048) return;
  const calls = new Set<string>();
  for (let i = 0; i < content.length; i++) {
    const block = at(content, i);
    if (text(block, 'type') !== 'tool_use') continue;
    const id = text(block, 'id');
    if (!id || calls.has(id)) return;
    calls.add(id);
  }
  return calls.size ? calls : undefined;
}
function reorder(message: unknown, row: number, calls: ReadonlySet<string>): Patch | undefined {
  if (
    !plain(message) ||
    text(message, 'role') !== 'user' ||
    field(message, 'cache_control') !== undefined
  )
    return;
  const content = list(message, 'content');
  if (!content || content.length <= calls.size || content.length > 2048) return;
  const parts = ownedBlocks(content);
  if (!parts) return;
  const results: WireObject[] = [];
  const other: WireObject[] = [];
  const seen = new Set<string>();
  let changed = false;
  for (const part of parts) {
    const type = text(part, 'type');
    if (type === 'tool_result') {
      const id = text(part, 'tool_use_id');
      if (!id || !calls.has(id) || seen.has(id)) return;
      seen.add(id);
      results.push(part);
      changed ||= other.length > 0;
    } else if (type === 'text' || type === 'image' || type === 'document') other.push(part);
    else return;
  }
  if (!changed || seen.size !== calls.size) return;
  return { row, message, content: [...results, ...other] };
}
export function repairMessages(payload: unknown) {
  if (!plain(payload)) return;
  const rows = list(payload, 'messages');
  if (!rows || rows.length < 2 || rows.length > 16384) return;
  const patches: Patch[] = [];
  let blocks = 0;
  for (let row = 1; row < rows.length; row++) {
    const value = at(rows, row);
    const length = list(value, 'content')?.length ?? 0;
    blocks += length;
    if (blocks > 65536) return;
    if (!length || text(value, 'role') !== 'user') continue;
    const calls = requested(at(rows, row - 1));
    if (!calls) continue;
    const patch = reorder(value, row, calls);
    if (patch) patches.push(patch);
  }
  if (!patches.length) return;
  const messages: unknown[] = [];
  for (let i = 0; i < rows.length; i++) {
    const value = at(rows, i);
    if (!data(value)) return;
    messages.push(value);
  }
  for (const { row, message, content } of patches) messages[row] = { ...message, content };
  return { payload: { ...payload, messages }, rows: patches.length };
}
