interface Candidate {
  name: string;
  description: string;
  group?: string;
  parameters?: string[];
}

function normalize(value: string) {
  return value.normalize('NFKC').toLowerCase();
}

function keywordScore(field: string, term: string) {
  if (field === term) return 5;
  const position = field.indexOf(term);
  if (position < 0) return 0;
  if (position === 0) return 4;
  if (/[\s_\-.]/.test(field[position - 1]!)) return 3;
  return 1;
}

function score(candidate: Candidate, phrase: string, terms: string[]) {
  const name = normalize(candidate.name);
  if (name === phrase) return Infinity;
  const description = normalize(candidate.description);
  const group = normalize(candidate.group ?? '');
  const parameters = candidate.parameters?.map(normalize) ?? [];
  let total = 0;
  for (const term of terms) {
    let match = Math.max(
      keywordScore(name, term) * 4,
      keywordScore(group, term) * 2,
      keywordScore(description, term),
    );
    for (const key of parameters) match = Math.max(match, keywordScore(key, term) * 2);
    if (!match) return 0;
    total += match;
  }
  return total;
}

export function catalogSearch<T extends Candidate>(candidates: readonly T[], query = '') {
  const phrase = normalize(query.trim());
  const terms = [...new Set(phrase.split(/\s+/).filter(Boolean))];
  const ranked = candidates.flatMap((item) => {
    const weight = terms.length ? score(item, phrase, terms) : 1;
    if (!weight) return [];
    return [{ item, weight }];
  });
  ranked.sort(
    (left, right) =>
      right.weight - left.weight ||
      (left.item.name < right.item.name ? -1 : left.item.name > right.item.name ? 1 : 0),
  );
  return ranked.map((row) => row.item);
}
