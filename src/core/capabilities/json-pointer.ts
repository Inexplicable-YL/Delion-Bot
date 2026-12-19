export function pointerPart(value: string) {
  return value.replaceAll('~', '~0').replaceAll('/', '~1');
}

export function pointerSegments(pointer: string) {
  if (pointer === '') return [];
  if (!pointer.startsWith('/') || /~(?![01])/.test(pointer))
    throw new Error('Expected a JSON Pointer. Start with / and escape ~ as ~0 and / as ~1.');
  return pointer
    .slice(1)
    .split('/')
    .map((part) => part.replaceAll('~1', '/').replaceAll('~0', '~'));
}

export function jsonAt(root: unknown, pointer: string) {
  let node = root;
  for (const part of pointerSegments(pointer)) {
    if (!node || typeof node !== 'object' || !Object.hasOwn(node, part))
      throw new Error('No value at that JSON Pointer.');
    if (Array.isArray(node)) {
      if (!/^(?:0|[1-9]\d*)$/.test(part)) throw new Error('Use a zero-based array index.');
      node = node[Number(part)];
    } else node = (node as Record<string, unknown>)[part];
  }
  return node;
}
