import { createHash } from 'node:crypto';
export function fingerprint(value: unknown) {
  const digest = createHash('sha256');
  const visiting = new Set<object>();
  let left = 60000;
  function collect(item: unknown, depth: number) {
    if (depth > 80 || --left < 0) throw new Error('Tool definition exceeds the catalog limits');
    if (!item || typeof item !== 'object') {
      digest.update(typeof item + ':' + (JSON.stringify(item) ?? '') + ';');
      return;
    }
    if (visiting.has(item)) throw new Error('Circular tool definition');
    visiting.add(item);
    if (Array.isArray(item)) {
      digest.update('[');
      for (const child of item) collect(child, depth + 1);
      digest.update(']');
    } else {
      digest.update('{');
      for (const key of Object.keys(item).sort()) {
        digest.update(JSON.stringify(key));
        collect(Reflect.get(item, key), depth + 1);
      }
      digest.update('}');
    }
    visiting.delete(item);
  }
  collect(value, 0);
  return digest.digest('hex');
}
