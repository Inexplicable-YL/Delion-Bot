import { lexicalTerms, queryTerms, type QueryTerms } from './terms';

export interface SearchDocument<T> {
  value: T;
  text: string;
  weight?: number;
}

interface Occurrence {
  start: number;
  end: number;
  key: string;
}

interface Match<T> {
  document: SearchDocument<T>;
  order: number;
  hits: Map<string, number>;
  exact: number;
  length: number;
  passage: Passage;
}

interface Passage {
  start: number;
  end: number;
  score: number;
}

export interface Ranked<T> {
  value: T;
  text: string;
  start: number;
  end: number;
  matched: string[];
  exact: boolean;
  score: number;
  order: number;
}

class NearbyTerms {
  private readonly latest = new Map<string, Occurrence>();
  private readonly recent: Occurrence[] = [];
  private score = 0;
  private first = 0;
  readonly best: Passage = { start: 0, end: 0, score: 0 };

  constructor(private readonly query: QueryTerms) {}

  add(hit: Occurrence, weight: number) {
    while (this.first < this.recent.length) {
      const previous = this.recent[this.first]!;
      if (hit.end - previous.start <= 256) break;
      if (this.latest.get(previous.key) === previous) {
        this.latest.delete(previous.key);
        this.score -= this.query.terms.get(previous.key)!;
      }
      this.first++;
    }
    if (this.first > 256) {
      this.recent.splice(0, this.first);
      this.first = 0;
    }
    if (!this.latest.has(hit.key)) this.score += weight;
    this.recent.push(hit);
    this.latest.set(hit.key, hit);
    while (this.first < this.recent.length - 1) {
      const previous = this.recent[this.first]!;
      if (this.latest.get(previous.key) === previous) break;
      this.first++;
    }
    const start = this.recent[this.first]!.start;
    const score = this.score / (1 + (hit.end - start) / 512);
    if (score <= this.best.score) return;
    this.best.start = start;
    this.best.end = hit.end;
    this.best.score = score;
  }
}

function matchDocument<T>(
  document: SearchDocument<T>,
  order: number,
  query: QueryTerms,
): Match<T> | undefined {
  const hits = new Map<string, number>();
  const nearby = new NearbyTerms(query);
  let length = 0;
  const exact = document.text.indexOf(query.phrase);
  for (const term of lexicalTerms(document.text)) {
    length++;
    const weight = query.terms.get(term.key);
    if (!weight) continue;
    hits.set(term.key, (hits.get(term.key) ?? 0) + 1);
    if (exact < 0) nearby.add(term, weight);
  }
  if (!hits.size && exact < 0) return;
  const passage =
    exact < 0
      ? nearby.best
      : {
          start: exact,
          end: exact + query.phrase.length,
          score: query.terms.size,
        };
  return { document, order, hits, exact, length, passage };
}

function scoreDocument<T>(
  match: Match<T>,
  frequencies: Map<string, number>,
  query: QueryTerms,
  count: number,
  average: number,
): Ranked<T> {
  const { hits, document, length, passage, order, exact } = match;
  const normalization = 0.5 + (0.5 * length) / average;
  let score = 0;
  for (const [key, frequency] of hits) {
    const containing = frequencies.get(key)!;
    const rarity = Math.log(1 + (count - containing + 0.5) / (containing + 0.5));
    const weight = query.terms.get(key)!;
    const saturation = (frequency * 2.2) / (frequency + 1.2 * normalization);
    score += weight * saturation * (0.5 + rarity);
  }
  const coverage = hits.size / Math.max(1, query.terms.size);
  score *= 0.6 + coverage;
  score += passage.score * 0.75;
  if (exact >= 0) score += 4 + query.terms.size;
  return {
    value: document.value,
    text: document.text,
    start: passage.start,
    end: passage.end,
    matched: [...hits.keys()],
    exact: exact >= 0,
    score: score * (document.weight ?? 1),
    order,
  };
}

export function rankDocuments<T>(documents: Iterable<SearchDocument<T>>, queryText: string) {
  const query = queryTerms(queryText);
  if (!query.phrase) throw new Error('Provide a nonempty search query.');
  const matches: Match<T>[] = [];
  const frequencies = new Map<string, number>();
  let length = 0;
  let count = 0;
  for (const document of documents) {
    const match = matchDocument(document, count++, query);
    if (!match) continue;
    matches.push(match);
    length += match.length;
    for (const term of match.hits.keys()) frequencies.set(term, (frequencies.get(term) ?? 0) + 1);
  }
  const average = length / Math.max(1, matches.length) || 1;
  return matches
    .map((match) => scoreDocument(match, frequencies, query, count, average))
    .sort((a, b) => b.score - a.score || b.order - a.order);
}
