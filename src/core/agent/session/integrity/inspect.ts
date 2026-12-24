import { randomUUID } from 'node:crypto';

export const repairableIssues = [
  'missing-header',
  'truncated-tail',
  'malformed-line',
  'invalid-entry',
  'duplicate-id',
  'missing-parent',
  'parent-cycle',
  'orphan-tool-result',
] as const;

export const historyIssues = ['history-changed', 'history-shortened'] as const;

export const sessionIssues = [...repairableIssues, ...historyIssues, 'dangling-tool-call'] as const;

export type SessionIssue = (typeof sessionIssues)[number];
export type IssueCounts = Partial<Record<SessionIssue, number>>;

export const ORPHAN_RESULT = 'nisyro-orphan-tool-result';
export const INVALID_ENTRY = 'nisyro-invalid-entry';

export interface Inspection {
  readable: boolean;
  version: number;
  entries: number;
  issues: IssueCounts;
  leaf: string | null;
}

export interface InspectOptions {
  emit?: (line: string) => void;
  header?: () => string;
}

interface Entry {
  type: string;
  id?: unknown;
  parentId?: unknown;
  message?: unknown;
  [key: string]: unknown;
}

interface Node {
  parent: string | null;
  start: number;
  end: number;
  calls?: readonly string[];
  result?: string;
  boundary?: true;
}

type ObjectValue = Record<string, unknown>;

const entryStart = /\{"type":"[a-z_]+","id":"/g;
const entryLink =
  /"type":"[a-z_]{1,40}","id":"([^"\\]{1,200})","parentId":(?:null|"([^"\\]{1,200})")/;
const entryLinkBytes = 4096;
const longestId = 200;
const maxSalvageAttempts = 16;
const boundaryTypes = new Set(['compaction', 'branch_summary', 'context_edit']);

const isObject = (value: unknown): value is ObjectValue =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function parseLine(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function salvage(line: string): string | undefined {
  let attempts = 0;
  for (const { index } of line.matchAll(entryStart)) {
    if (index === 0) continue;
    if (++attempts > maxSalvageAttempts) return undefined;
    const text = line.slice(index);
    if (isObject(parseLine(text))) return text;
  }
  return undefined;
}

function validMessage(message: unknown): message is ObjectValue & { role: string } {
  if (!isObject(message) || typeof message.role !== 'string') return false;
  if (message.content === undefined || message.content === null) return true;
  if (message.role === 'assistant' || message.role === 'toolResult')
    return Array.isArray(message.content);
  return (
    message.role !== 'user' || typeof message.content === 'string' || Array.isArray(message.content)
  );
}

function validEntry(value: ObjectValue, structured: boolean): value is Entry {
  if (typeof value.type !== 'string') return false;
  if (value.type === 'session') return typeof value.id === 'string';
  if (structured && (typeof value.id !== 'string' || !value.id)) return false;
  return value.type !== 'message' || validMessage(value.message);
}

function quarantined(value: ObjectValue): Entry | undefined {
  const { id, parentId, timestamp, type } = value;
  if (typeof id !== 'string' || !id || type === 'session') return undefined;
  return { type: 'custom', customType: INVALID_ENTRY, data: value, id, parentId, timestamp };
}

function toolCalls(content: unknown): string[] {
  if (!Array.isArray(content)) return [];
  return content.flatMap((block: unknown) =>
    isObject(block) && block.type === 'toolCall' && typeof block.id === 'string' ? [block.id] : [],
  );
}

class SessionInspector {
  readonly issues: IssueCounts = {};
  entries = 0;
  version = 0;
  previous: string | null = null;
  private readonly nodes = new Map<string, Node>();
  private readonly renamed = new Map<string, string>();
  private readonly calls = new Set<string>();
  private readonly lost = new Map<string, string | null>();
  private readonly successors = new Map<string, string>();
  private lastOffsets: Map<string, number> | undefined;

  constructor(
    private readonly content: Buffer,
    private readonly options: InspectOptions,
  ) {}

  run(): Inspection {
    let torn = false;
    let tail = '';
    for (let start = 0; start < this.content.length;) {
      const newline = this.content.indexOf(0x0a, start);
      const end = newline < 0 ? this.content.length : newline;
      const line = this.content.toString('utf8', start, end);
      if (line.trim()) {
        if (torn) this.found('malformed-line');
        torn = !this.accept(line, start, end);
        tail = line;
      }
      start = end + 1;
    }
    if (torn) this.found('truncated-tail');
    const origin = torn ? this.lose(tail) : undefined;
    const leaf = (origin && this.surviving(origin)) ?? this.previous;
    const dangling = this.version >= 2 ? this.danglingCalls(leaf) : 0;
    if (dangling) this.issues['dangling-tool-call'] = dangling;
    return {
      readable: this.version > 0,
      version: this.version,
      entries: this.entries,
      issues: this.issues,
      leaf,
    };
  }

  private found(issue: SessionIssue) {
    this.issues[issue] = (this.issues[issue] ?? 0) + 1;
  }

  private accept(line: string, start: number, end: number): boolean {
    let text = line;
    let value = parseLine(line);
    if (value === undefined) {
      this.lose(line);
      const rest = salvage(line);
      if (rest === undefined) return false;
      this.found('malformed-line');
      text = rest;
      value = parseLine(rest);
    }
    if (!isObject(value) || !validEntry(value, this.version !== 1)) {
      this.found('invalid-entry');
      const kept = this.version >= 2 && isObject(value) ? quarantined(value) : undefined;
      if (!kept) {
        this.lose(line);
        return true;
      }
      value = kept;
      text = JSON.stringify(kept);
    }
    if (!isObject(value) || !validEntry(value, this.version !== 1)) return true;
    if (!this.version) this.start(value);
    if (value.type === 'session') {
      this.options.emit?.(text);
      return true;
    }
    if (this.version < 2) {
      this.entries++;
      this.options.emit?.(text);
      return true;
    }
    this.link(value as Entry & { id: string }, text, start, end);
    return true;
  }

  private start(first: Entry) {
    if (first.type === 'session') {
      this.version = typeof first.version === 'number' ? first.version : 1;
      return;
    }
    this.found('missing-header');
    this.version = 3;
    if (this.options.header) this.options.emit?.(this.options.header());
  }

  private link(entry: Entry & { id: string }, text: string, start: number, end: number) {
    const original = { ...entry };
    let changed = false;
    for (const key of ['parentId', 'targetId', 'firstKeptEntryId']) {
      const reference = entry[key];
      const next = typeof reference === 'string' ? this.renamed.get(reference) : undefined;
      if (next === undefined) continue;
      entry[key] = next;
      changed = true;
    }
    const known = this.nodes.get(entry.id);
    if (known) {
      this.found('duplicate-id');
      if (this.content.subarray(known.start, known.end).equals(this.content.subarray(start, end)))
        return;
      entry.id = this.newId();
      this.renamed.set(original.id, entry.id);
      changed = true;
    }
    const parent = typeof entry.parentId === 'string' ? entry.parentId : null;
    const missing = parent === null ? entry.parentId === undefined : !this.nodes.has(parent);
    if (missing && (parent !== null || this.previous !== null)) {
      const surviving = parent === null ? undefined : this.surviving(parent);
      const later =
        surviving === undefined && (parent === original.id || this.appearsLater(parent, end));
      this.found(later ? 'parent-cycle' : 'missing-parent');
      if (parent !== null && !this.successors.has(parent)) this.successors.set(parent, entry.id);
      entry.parentId = surviving === undefined ? this.previous : surviving;
      changed = true;
    }
    const kept = entry.firstKeptEntryId;
    const successor =
      typeof kept === 'string' && !this.nodes.has(kept) && this.successors.get(kept);
    if (successor) {
      entry.firstKeptEntryId = successor;
      changed = true;
    }
    const node: Node = {
      parent: typeof entry.parentId === 'string' ? entry.parentId : null,
      start,
      end,
    };
    let output: object = entry;
    if (entry.type === 'message') {
      const orphan = this.message(entry, node);
      if (orphan) {
        output = orphan;
        changed = true;
      }
    } else if (boundaryTypes.has(entry.type)) node.boundary = true;
    this.nodes.set(entry.id, node);
    this.previous = entry.id;
    this.entries++;
    this.options.emit?.(changed ? JSON.stringify(output) : text);
  }

  private message(entry: Entry & { id: string }, node: Node): object | undefined {
    const message = entry.message as ObjectValue;
    if (message.role === 'toolResult') {
      const id = message.toolCallId;
      if (typeof id === 'string' && this.calls.has(id)) {
        node.result = id;
        return undefined;
      }
      this.found('orphan-tool-result');
      return {
        type: 'custom',
        customType: ORPHAN_RESULT,
        data: message,
        id: entry.id,
        parentId: entry.parentId,
        timestamp: entry.timestamp,
      };
    }
    if (message.role === 'assistant') {
      const calls = toolCalls(message.content);
      for (const id of calls) this.calls.add(id);
      node.calls = message.stopReason === 'error' || message.stopReason === 'aborted' ? [] : calls;
    } else if (message.role === 'user') node.boundary = true;
    return undefined;
  }

  private lose(line: string): string | undefined {
    const link = entryLink.exec(line.slice(0, entryLinkBytes));
    if (!link) return undefined;
    const [, id = '', parent] = link;
    this.lost.set(id, parent ?? null);
    return parent;
  }

  private surviving(id: string): string | null | undefined {
    let current: string | null | undefined = id;
    for (let step = 0; step <= this.lost.size; step++) {
      if (typeof current !== 'string' || this.nodes.has(current)) return current;
      current = this.lost.get(current);
    }
    return undefined;
  }

  private appearsLater(id: string | null, from: number) {
    if (id === null) return false;
    this.lastOffsets ??= this.locateEntries();
    return (this.lastOffsets.get(id) ?? -1) >= from;
  }

  private locateEntries() {
    const offsets = new Map<string, number>();
    const marker = '","parentId"';
    const opening = '"id":"';
    for (
      let at = this.content.indexOf(marker);
      at >= 0;
      at = this.content.indexOf(marker, at + marker.length)
    ) {
      const lead = this.content.toString('utf8', Math.max(0, at - longestId), at);
      const start = lead.lastIndexOf(opening);
      if (start >= 0) offsets.set(lead.slice(start + opening.length), at);
    }
    return offsets;
  }

  private newId() {
    let id: string;
    do id = randomUUID().slice(0, 8);
    while (this.nodes.has(id));
    return id;
  }

  private danglingCalls(leaf: string | null) {
    const results = new Set<string>();
    let id = leaf;
    while (id !== null) {
      const node = this.nodes.get(id);
      if (!node || node.boundary) return 0;
      if (node.calls) return new Set(node.calls.filter((call) => !results.has(call))).size;
      if (node.result) results.add(node.result);
      id = node.parent;
    }
    return 0;
  }
}

export function inspectSession(content: Buffer, options: InspectOptions = {}): Inspection {
  return new SessionInspector(content, options).run();
}

export function hasIssue(issues: IssueCounts, kinds: readonly SessionIssue[]): boolean {
  return kinds.some((kind) => (issues[kind] ?? 0) > 0);
}
