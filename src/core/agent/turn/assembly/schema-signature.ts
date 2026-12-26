import { objectNode, issueListingTooCostly, resolveReference } from './schema-cost';
export function toolSignature(
  name: string,
  parameters: unknown,
  result: string,
  used: Set<string>,
) {
  const aliases: string[] = [];
  const resolved = new Map<string, string>();
  let tokens = 3000;
  function render(schema: unknown, depth: number): string {
    if (depth > 18 || --tokens < 0 || !objectNode(schema)) return 'unknown';
    const child = (spec: unknown) => render(spec, depth + 1);
    if (typeof schema.$ref === 'string') {
      const ref = schema.$ref;
      const seen = resolved.get(ref);
      if (seen) return seen;
      const next = resolveReference(parameters, ref);
      if (!next || resolved.size >= 40) return 'unknown';
      const stem = ('T_' + name + '_' + (ref.split('/').pop() || 'Root'))
        .replace(/[^a-zA-Z0-9_]/g, '_')
        .slice(0, 120);
      let alias = stem;
      let n = 1;
      while (used.has(alias)) alias = stem + '_' + ++n;
      used.add(alias);
      resolved.set(ref, alias);
      const body = child(next);
      aliases.push('type ' + alias + ' = ' + (body === alias ? 'unknown' : body) + ';');
      return alias;
    }
    if (Array.isArray(schema.enum) && schema.enum.length > 0 && schema.enum.length <= 20)
      return schema.enum.map((v) => JSON.stringify(v)).join(' | ');
    for (const field of ['oneOf', 'anyOf', 'allOf']) {
      const set = schema[field];
      if (Array.isArray(set) && set.length > 0)
        return '(' + set.map(child).join(field === 'allOf' ? ' & ' : ' | ') + ')';
    }
    if (Array.isArray(schema.type))
      return schema.type.map((type) => child({ ...schema, type })).join(' | ');
    if (schema.type === 'integer') return 'number';
    if (schema.type === 'array') return 'Array<' + child(schema.items) + '>';
    if (schema.type === 'object' || objectNode(schema.properties)) {
      if (!objectNode(schema.properties)) return 'Record<string, unknown>';
      const required = new Set(Array.isArray(schema.required) ? schema.required : []);
      const fields = Object.entries(schema.properties).map(
        ([k, v]) => JSON.stringify(k) + (required.has(k) ? ': ' : '?: ') + child(v),
      );
      return '{ ' + fields.join('; ') + ' }';
    }
    return typeof schema.type === 'string' &&
      ['string', 'number', 'null', 'boolean'].includes(schema.type)
      ? schema.type
      : 'unknown';
  }
  const type = issueListingTooCostly(parameters, {}) ? 'object' : render(parameters, 0);
  const prefix = 'tools[' + JSON.stringify(name) + '](args: ';
  const line = prefix + type + '): ' + result;
  return line.length + aliases.join('').length > 16000
    ? { aliases: [], lines: [prefix + 'object): ' + result] }
    : { aliases, lines: [line] };
}
