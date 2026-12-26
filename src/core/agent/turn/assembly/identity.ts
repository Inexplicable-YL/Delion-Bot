import { types } from 'node:util';
import { createHash } from 'node:crypto';
export function fingerprint(value: unknown) {
  const digest = createHash('sha256');
  const visiting = new Set<object>();
  let left = 60000;
  function field(item: object, key: string) {
    const property = Object.getOwnPropertyDescriptor(item, key);
    if (!property || !('value' in property)) throw new Error('Invalid tool definition property');
    const value: unknown = property.value;
    return value;
  }
  function collect(item: unknown, depth: number) {
    if (depth > 80 || --left < 0) throw new Error('Tool definition exceeds the catalog limits');
    if (!item || typeof item !== 'object') {
      digest.update(typeof item + ':' + (JSON.stringify(item) ?? '') + ';');
      return;
    }
    if (types.isProxy(item)) throw new Error('Invalid definition proxy');
    if (visiting.has(item)) throw new Error('Circular tool definition');
    visiting.add(item);
    if (Array.isArray(item)) {
      digest.update('[');
      if (item.length > left) throw new Error('Tool definition exceeds the catalog limits');
      for (let i = 0; i < item.length; i++) collect(field(item, String(i)), depth + 1);
      digest.update(']');
    } else {
      digest.update('{');
      for (const key of Object.keys(item).sort()) {
        digest.update(JSON.stringify(key));
        collect(field(item, key), depth + 1);
      }
      digest.update('}');
    }
    visiting.delete(item);
  }
  collect(value, 0);
  return digest.digest('hex');
}
