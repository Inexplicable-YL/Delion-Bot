import type { ToolDefinition } from '@earendil-works/pi-coding-agent';

const normalize = (text: string) => text.normalize('NFKC').toLowerCase();

function words(text: string) {
  const separated = text
    .normalize('NFKC')
    .replace(/(\p{Lu}+)(\p{Lu}\p{Ll})/gu, '$1 $2')
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2');
  const tokens = new Map<string, number>();
  const add = (token: string) => tokens.set(token, (tokens.get(token) ?? 0) + 1);
  for (const part of separated.toLowerCase().match(/\p{Script=Han}+|[\p{L}\p{N}]+/gu) ?? []) {
    if (!/^\p{Script=Han}/u.test(part)) add(part);
    else {
      const chars = Array.from(part);
      for (const [i, char] of chars.entries()) {
        add(char);
        if (i) add(chars[i - 1] + char);
      }
    }
  }
  return tokens;
}

function parameterTerms(parameters: ToolDefinition['parameters']) {
  const names: string[] = [];
  const descriptions: string[] = [];
  const pending: unknown[] = [parameters];
  while (pending.length) {
    const value = pending.pop();
    if (!value || typeof value !== 'object') continue;
    if (Array.isArray(value)) {
      pending.push(...value);
      continue;
    }
    for (const [key, field] of Object.entries(value)) {
      if (key === 'properties' && field && typeof field === 'object') {
        names.push(...Object.keys(field));
        pending.push(...Object.values(field));
      } else if ((key === 'title' || key === 'description') && typeof field === 'string')
        descriptions.push(field);
      else if (key === 'enum' && Array.isArray(field))
        descriptions.push(...field.filter((v) => typeof v === 'string'));
      else if (
        [
          'items',
          'prefixItems',
          'oneOf',
          'anyOf',
          'allOf',
          'additionalProperties',
          'if',
          'then',
          'else',
          'not',
          'contains',
        ].includes(key)
      )
        pending.push(field);
      else if (
        (key === '$defs' ||
          key === 'definitions' ||
          key === 'patternProperties' ||
          key === 'dependentSchemas') &&
        field &&
        typeof field === 'object'
      )
        pending.push(...Object.values(field));
    }
  }
  return { names: names.join(' '), descriptions: descriptions.join(' ') };
}

export function createConnectorIndex(tools: readonly ToolDefinition[]) {
  const postings = new Map<string, Map<number, number>>();
  const exact = new Map<string, number[]>();
  const lengths: number[] = [];

  for (const [index, tool] of tools.entries()) {
    const name = normalize(tool.name);
    const ids = exact.get(name) ?? [];
    ids.push(index);
    exact.set(name, ids);
    const params = parameterTerms(tool.parameters);
    const fields = [
      [tool.name, 8],
      [tool.namespace?.name ?? '', 5],
      [params.names, 4],
      [tool.description, 3],
      [params.descriptions, 1],
    ] as const;
    let length = 0;
    for (const [text, weight] of fields) {
      for (const [word, count] of words(text)) {
        length += count;
        let matches = postings.get(word);
        if (!matches) {
          matches = new Map();
          postings.set(word, matches);
        }
        matches.set(index, (matches.get(index) ?? 0) + weight * Math.min(4, count));
      }
    }
    lengths.push(length);
  }
  const average = lengths.reduce((sum, n) => sum + n, 0) / lengths.length || 1;
  return (query: string) => {
    const exactMatches = new Set<number>();
    const keywords: string[] = [];
    for (const item of query.trim().split(/[\s,]+/)) {
      const indices = exact.get(normalize(item));
      if (indices) for (const index of indices) exactMatches.add(index);
      else keywords.push(item);
    }
    const scores = new Map<number, { matched: number; score: number }>();
    for (const word of words(keywords.join(' ')).keys()) {
      const matches = postings.get(word);
      if (!matches) continue;
      const specificity = 1 + Math.log((tools.length + 1) / (matches.size + 1));
      for (const [index, weight] of matches) {
        if (exactMatches.has(index)) continue;
        const score = scores.get(index) ?? { matched: 0, score: 0 };
        score.matched++;
        const normalization = 0.35 + (0.65 * lengths[index]!) / average;
        score.score += (specificity * weight * 2.5) / (weight + 1.5 * normalization);
        scores.set(index, score);
      }
    }
    const ranked = [...scores].sort(
      ([a, left], [b, right]) => right.matched - left.matched || right.score - left.score || a - b,
    );
    return [...exactMatches, ...ranked.map(([index]) => index)].map((index) => tools[index]!);
  };
}
