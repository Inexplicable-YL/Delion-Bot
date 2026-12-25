import { types } from 'node:util';
export interface ArgumentLimits {
  depth: number;
  nodes: number;
  bytes: number;
  maxKeys: number;
}
const defaults: ArgumentLimits = {
  depth: 128,
  nodes: 200000,
  bytes: 16 * 1024 * 1024,
  maxKeys: 50000,
};
type Issue =
  'bytes' | 'nodes' | 'depth' | 'cycle' | 'root' | 'keys' | 'number' | 'type' | 'property';
type Result = { valid: true; bytes: number; nodes: number } | { valid: false; issue: Issue };
interface Visit {
  value: unknown;
  depth: number;
  exit?: boolean;
}
function bytes(value: string) {
  return Buffer.byteLength(JSON.stringify(value));
}
export function validateToolArguments(
  value: unknown,
  options: Partial<ArgumentLimits> = {},
): Result {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return { valid: false, issue: 'root' };
  const limits = { ...defaults, ...options };
  const ancestors = new Set<object>();
  const stack: Visit[] = [{ value, depth: 0 }];
  let nodes = 0;
  let total = 0;
  while (stack.length) {
    const frame = stack.pop();
    if (!frame) break;
    const { value: current, depth } = frame;
    if (frame.exit) {
      if (current && typeof current === 'object') ancestors.delete(current);
      continue;
    }
    nodes++;
    if (nodes > limits.nodes) return { valid: false, issue: 'nodes' };
    if (depth > limits.depth) return { valid: false, issue: 'depth' };
    if (current === null) total += 4;
    else if (typeof current === 'string') {
      if (current.length > limits.bytes - total) return { valid: false, issue: 'bytes' };
      total += bytes(current);
    } else if (typeof current === 'number') {
      if (!Number.isFinite(current)) return { valid: false, issue: 'number' };
      total += JSON.stringify(current).length;
    } else if (typeof current === 'boolean') total += current ? 4 : 5;
    else if (typeof current === 'object') {
      if (types.isProxy(current)) return { valid: false, issue: 'type' };
      if (ancestors.has(current)) return { valid: false, issue: 'cycle' };
      const array = Array.isArray(current);
      if (
        !array &&
        Object.getPrototypeOf(current) !== Object.prototype &&
        Object.getPrototypeOf(current) !== null
      )
        return { valid: false, issue: 'type' };
      if (array && current.length > limits.nodes - nodes) return { valid: false, issue: 'nodes' };
      if (array && Object.getPrototypeOf(current) !== Array.prototype)
        return { valid: false, issue: 'type' };
      const keys = Object.keys(current);
      if (Reflect.ownKeys(current).length !== keys.length + (array ? 1 : 0))
        return { valid: false, issue: 'property' };
      if (!array && keys.length > limits.maxKeys) return { valid: false, issue: 'keys' };
      if (array && keys.length !== current.length) return { valid: false, issue: 'property' };
      if (keys.length > limits.nodes - nodes) return { valid: false, issue: 'nodes' };
      total += 2 + Math.max(0, keys.length - 1);
      ancestors.add(current);
      stack.push({ value: current, depth, exit: true });
      for (const [index, key] of keys.entries()) {
        if (array && key !== String(index)) return { valid: false, issue: 'property' };
        const descriptor = Object.getOwnPropertyDescriptor(current, key);
        if (!descriptor || !('value' in descriptor)) return { valid: false, issue: 'property' };
        if (!array) total += bytes(key) + 1;
        stack.push({ value: descriptor.value, depth: depth + 1 });
      }
    } else return { valid: false, issue: 'type' };
    if (total > limits.bytes) return { valid: false, issue: 'bytes' };
  }
  return { valid: true, bytes: total, nodes };
}
