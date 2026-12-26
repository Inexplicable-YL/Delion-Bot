import type { JsonObject } from '@earendil-works/pi-ai';
import { isDeepStrictEqual } from 'node:util';
import { objectNode, issueListingTooCostly, resolveReference } from './schema-cost';
import { validateToolArguments as inspect } from '../execution/value';
export async function repairRuntimeToolInput(schema: unknown, value: Record<string, unknown>) {
  const failed = { value, validation: { valid: false } };
  if (!objectNode(schema) || issueListingTooCostly(schema, value) || !inspect(value).valid)
    return failed;
  const { validateToolArguments } = await import('@earendil-works/pi-ai');
  function accepts(input: Record<string, unknown>) {
    try {
      const parsed = validateToolArguments(
        { name: 'candidate', description: '', parameters: schema as JsonObject },
        {
          type: 'toolCall',
          id: 'candidate',
          name: 'candidate',
          arguments: structuredClone(input) as JsonObject,
        },
      );
      return isDeepStrictEqual(input, parsed);
    } catch {
      return false;
    }
  }
  if (accepts(value)) return { value, validation: { valid: true } };
  let conversions = 0;
  let left = 10000;
  function repair(raw: unknown, spec: unknown, depth: number): unknown {
    if (--left < 0 || depth > 24 || !objectNode(spec)) return raw;
    if (typeof spec.$ref === 'string')
      return repair(raw, resolveReference(schema, spec.$ref), depth + 1);
    if (spec.anyOf || spec.oneOf || spec.allOf || spec.not || spec.if) return raw;
    let current = raw;
    if (
      typeof current === 'string' &&
      (spec.type === 'object' || spec.type === 'array') &&
      current.trimStart().startsWith(spec.type === 'array' ? '[' : '{')
    ) {
      if (++conversions > 32 || current.length > 131072) return raw;
      try {
        current = JSON.parse(current, (_key, v: unknown) => {
          if (
            typeof v === 'number' &&
            (!Number.isFinite(v) || (Number.isInteger(v) && !Number.isSafeInteger(v)))
          )
            throw new RangeError();
          return v;
        });
      } catch {
        return raw;
      }
    }
    if (Array.isArray(current) && spec.type === 'array' && objectNode(spec.items))
      return current.map((item) => repair(item, spec.items, depth + 1));
    const props = spec.properties;
    if (objectNode(current) && objectNode(props))
      return Object.fromEntries(
        Object.entries(current).map(([key, item]) => [
          key,
          Object.hasOwn(props, key) ? repair(item, props[key], depth + 1) : item,
        ]),
      );
    return current;
  }
  const result = repair(value, schema, 0);
  if (
    !conversions ||
    conversions > 32 ||
    left < 0 ||
    !objectNode(result) ||
    !inspect(result).valid ||
    !accepts(result)
  )
    return failed;
  return { value: result, validation: { valid: true } };
}
