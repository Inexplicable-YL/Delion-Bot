import { types } from 'node:util';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
interface Counters {
  nodes: number;
  bytes: number;
  keys: number;
}
const perDefinition = { nodes: 60000, bytes: 8 * 1024 * 1024, keys: 20000 };
const aggregate = { nodes: 900000, bytes: 64 * 1024 * 1024, keys: 400000 };
function reject(reason: string): never {
  throw new Error('Invalid tool definition: ' + reason);
}
function spend(remaining: Counters, field: keyof Counters, cost: number) {
  remaining[field] -= cost;
  if (remaining[field] < 0) reject('catalog ' + field + ' limit exceeded');
}
function readField(object: object, key: string) {
  const property = Object.getOwnPropertyDescriptor(object, key);
  if (!property || !('value' in property)) return reject('accessor');
  const value: unknown = property.value;
  return value;
}
function measure(value: string, counters: Counters) {
  if (value.length > counters.bytes) reject('size');
  spend(counters, 'bytes', Buffer.byteLength(value));
}
export function definitionData(value: unknown, remaining: Counters = { ...perDefinition }) {
  const visiting = new Set<object>();
  function visit(item: unknown, depth: number): unknown {
    if (depth > 80) reject('depth');
    spend(remaining, 'nodes', 1);
    if (item === undefined || item === null || typeof item === 'boolean') return item;
    if (typeof item === 'number') {
      if (!Number.isFinite(item)) reject('non-finite number');
      return item;
    }
    if (typeof item === 'string') {
      measure(item, remaining);
      return item;
    }
    if (typeof item !== 'object' || types.isProxy(item)) return reject('unsafe value');
    if (visiting.has(item)) return reject('Circular tool definition');
    visiting.add(item);
    const prototype = Object.getPrototypeOf(item);
    const array = Array.isArray(item);
    if (
      array ? prototype !== Array.prototype : prototype !== null && prototype !== Object.prototype
    )
      reject('custom prototype');
    const keys = Object.keys(item);
    spend(remaining, 'keys', keys.length);
    if (keys.length > remaining.nodes) reject('size');
    if (array) {
      if (item.length !== keys.length) reject('sparse list');
      const copy: unknown[] = [];
      for (const [i, key] of keys.entries()) {
        if (key !== String(i)) reject('invalid index');
        copy.push(visit(readField(item, key), depth + 1));
      }
      visiting.delete(item);
      return copy;
    }
    const copy: Record<string, unknown> = {};
    for (const key of keys) {
      measure(key, remaining);
      const element = visit(readField(item, key), depth + 1);
      if (element !== undefined)
        Object.defineProperty(copy, key, {
          value: element,
          enumerable: true,
          configurable: true,
          writable: true,
        });
    }
    visiting.delete(item);
    return copy;
  }
  return visit(value, 0);
}
export class DefinitionIntake {
  private remaining = { ...aggregate };
  private originals = new WeakMap<ToolDefinition, ToolDefinition>();
  capture(tool: ToolDefinition) {
    if (!tool || typeof tool !== 'object' || types.isProxy(tool)) return reject('tool');
    const prior = this.originals.get(tool);
    if (prior) return prior;
    for (const key of Object.keys(tool)) readField(tool, key);
    if (
      typeof tool.name !== 'string' ||
      !tool.name.trim() ||
      tool.name.length > 512 ||
      Array.from(tool.name).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
    )
      reject('identifier');
    if (
      typeof tool.description !== 'string' ||
      typeof tool.label !== 'string' ||
      typeof tool.execute !== 'function'
    )
      reject('metadata');
    const budget = { ...perDefinition };
    const wire = definitionData(
      {
        name: tool.name,
        label: tool.label,
        description: tool.description,
        parameters: tool.parameters,
        namespace: tool.namespace,
        promptSnippet: tool.promptSnippet,
        promptGuidelines: tool.promptGuidelines,
      },
      budget,
    ) as Pick<
      ToolDefinition,
      | 'name'
      | 'label'
      | 'description'
      | 'parameters'
      | 'namespace'
      | 'promptSnippet'
      | 'promptGuidelines'
    >;
    if (!wire.parameters || typeof wire.parameters !== 'object' || Array.isArray(wire.parameters))
      reject('parameters');
    if (wire.namespace && (typeof wire.namespace.name !== 'string' || !wire.namespace.name.trim()))
      reject('namespace');
    for (const field of ['keys', 'nodes', 'bytes'] as const)
      spend(this.remaining, field, perDefinition[field] - budget[field]);
    const captured = { ...tool, ...wire };
    this.originals.set(tool, captured);
    this.originals.set(captured, captured);
    return captured;
  }
  collect(tools: readonly ToolDefinition[]) {
    if (tools.length > 8192) reject('count');
    const entries = new Map<string, ToolDefinition>();
    for (const raw of tools) {
      const tool = this.capture(raw);
      if (entries.has(tool.name)) throw new Error('Ambiguous tool registration: ' + tool.name);
      entries.set(tool.name, tool);
    }
    return entries;
  }
}
