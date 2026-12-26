export function objectNode(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
export function resolveReference(root: unknown, key: string) {
  if (key === '#') return root;
  if (!key.startsWith('#/')) return;
  let value = root;
  for (const segment of key.slice(2).split('/')) {
    const field = segment.replaceAll('~1', '/').replaceAll('~0', '~');
    if (!objectNode(value) || !Object.hasOwn(value, field)) return;
    value = value[field];
  }
  return value;
}
export function issueListingTooCostly(schema: unknown, input: unknown) {
  let remaining = 30000;
  let characters = 1048576;
  const active = new Set<object>();
  function inspect(value: unknown, depth: number): boolean {
    if (depth > 48 || --remaining < 0) return true;
    if (typeof value === 'string') {
      characters -= value.length;
      return characters < 0;
    }
    if (!value || typeof value !== 'object') return false;
    if (active.has(value)) return true;
    active.add(value);
    const keys = Object.keys(value);
    if (keys.length > remaining) return true;
    for (const name of keys) {
      characters -= name.length;
      if (characters < 0 || inspect(Reflect.get(value, name), depth + 1)) return true;
    }
    active.delete(value);
    return false;
  }
  return inspect(schema, 0) || inspect(input, 0);
}
