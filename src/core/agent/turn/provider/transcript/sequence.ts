import { at, data, field, list, text, type WireObject } from './records';
export interface Invocation {
  id: string;
  name: string;
  kind: 'function' | 'custom';
}
export interface Reply {
  id: string;
  name?: string;
  kind: Invocation['kind'];
}
export type Entry =
  | { type: 'calls'; items: Invocation[] }
  | { type: 'result'; reply: Reply }
  | { type: 'user' }
  | { type: 'barrier' };
export interface Format {
  property: 'messages' | 'input';
  decode: (value: WireObject, limit: Traversal) => Entry;
  consecutive: boolean;
}
export class Traversal {
  private remaining = 65536;
  get exceeded() {
    return this.remaining < 0;
  }
  charge(count: number) {
    this.remaining -= count;
    return !this.exceeded;
  }
}
export function identifier(value: unknown, property: string) {
  const id = text(value, property);
  if (!id || id !== id.trim() || /[\p{Cc}\p{Bidi_Control}]/u.test(id)) return;
  return id;
}
export function ordinary(value: unknown): value is WireObject {
  if (!data(value)) return false;
  const keys = Reflect.ownKeys(value);
  if (keys.length > 256) return false;
  for (const key of keys) {
    if (
      typeof key !== 'string' ||
      key === 'cache_control' ||
      key === 'cacheControl' ||
      key === 'signature' ||
      key === 'encrypted_content'
    )
      return false;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor?.enumerable || !('value' in descriptor)) return false;
  }
  return true;
}
export function textMessage(message: WireObject, allowed: ReadonlySet<string>, limit: Traversal) {
  const content = field(message, 'content');
  if (typeof content === 'string') return content.length > 0;
  const items = list(message, 'content');
  if (!items?.length || !limit.charge(items.length)) return false;
  for (let index = 0; index < items.length; index++) {
    const part = at(items, index);
    if (!ordinary(part) || !allowed.has(text(part, 'type') ?? '')) return false;
  }
  return true;
}
interface Group {
  last: number;
  offset: number;
  calls: Map<string, Invocation>;
  results: Set<string>;
  user: WireObject[];
  output: WireObject[];
}
interface Patch {
  offset: number;
  content: WireObject[];
}
class Sequence {
  private group?: Group;
  private seen = new Set<string>();
  private ambiguous = new Set<string>();
  private ready: Group[] = [];
  private affected = 0;
  private refused = 0;
  private many = 0;
  constructor(private format: Format) {}
  private discard() {
    if (this.group?.user.length) this.refused++;
    this.group = undefined;
  }
  private start(row: number, items: Invocation[]) {
    const prior = this.group;
    if (prior && (!this.format.consecutive || prior.user.length || prior.results.size))
      this.discard();
    const group = this.group ?? {
      last: row,
      offset: row + 1,
      calls: new Map<string, Invocation>(),
      results: new Set<string>(),
      user: [],
      output: [],
    };
    for (const item of items) {
      if (this.seen.has(item.id)) this.ambiguous.add(item.id);
      this.seen.add(item.id);
      group.calls.set(item.id, item);
    }
    if (group.calls.size > 1024) {
      this.discard();
      return;
    }
    group.offset = row + 1;
    this.group = group;
  }
  private reply(row: number, item: WireObject, reply: Reply) {
    const group = this.group;
    const call = group?.calls.get(reply.id);
    if (
      !group ||
      !call ||
      group.results.has(reply.id) ||
      call.kind !== reply.kind ||
      (reply.name !== undefined && call.name !== reply.name)
    ) {
      this.ambiguous.add(reply.id);
      this.discard();
      return;
    }
    group.output.push(item);
    group.results.add(reply.id);
    if (group.results.size !== group.calls.size) return;
    if (group.user.length) {
      group.last = row;
      this.ready.push(group);
    }
    this.group = undefined;
  }
  accept(row: number, item: WireObject, entry: Entry) {
    switch (entry.type) {
      case 'calls':
        this.start(row, entry.items);
        break;
      case 'user': {
        const group = this.group;
        if (!group) break;
        if (group.user.length >= 32) {
          this.discard();
          break;
        }
        group.user.push(item);
        break;
      }
      case 'result':
        this.reply(row, item, entry.reply);
        break;
      case 'barrier':
        this.discard();
        break;
    }
  }
  finish() {
    this.discard();
    const patches: Patch[] = [];
    for (const group of this.ready) {
      if ([...group.calls.keys()].some((id) => this.ambiguous.has(id))) {
        this.refused++;
        continue;
      }
      const length = group.last - group.offset + 1;
      if (length !== group.output.length + group.user.length) continue;
      this.affected += length;
      if (group.output.length > 1) this.many++;
      patches.push({ offset: group.offset, content: [...group.output, ...group.user] });
    }
    return { patches, refused: this.refused, parallel: this.many, rows: this.affected };
  }
}
export function repairSequence(payload: unknown, format: Format) {
  if (!ordinary(payload)) return;
  const source = list(payload, format.property);
  if (!source || source.length < 3 || source.length > 16384) return;
  const rows: WireObject[] = [];
  const sequence = new Sequence(format);
  const limit = new Traversal();
  for (let row = 0; row < source.length; row++) {
    const item = at(source, row);
    if (!ordinary(item)) return;
    const entry = format.decode(item, limit);
    if (limit.exceeded) return;
    rows.push(item);
    sequence.accept(row, item, entry);
  }
  const { patches, refused, parallel, rows: count } = sequence.finish();
  if (!patches.length) return;
  for (const patch of patches) {
    for (const [index, value] of patch.content.entries()) rows[patch.offset + index] = value;
  }
  return {
    payload: { ...payload, [format.property]: rows },
    rows: count,
    groups: patches.length,
    refused,
    parallel,
  };
}
