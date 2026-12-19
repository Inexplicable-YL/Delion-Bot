interface Term {
  key: string;
  start: number;
  end: number;
}

function normalized(word: string) {
  return word.normalize('NFKC').toLowerCase();
}

const fragments =
  /[\p{Lu}]+(?=\p{Lu}\p{Ll}|\p{N}|$)|\p{Lu}?[\p{Ll}\p{M}]+|[\p{N}]+|\p{Lu}+|[\p{Lo}\p{Lm}]+/gu;

function* identifiers(word: string, offset: number): Generator<Term> {
  if (word.length > 128) {
    for (let i = 0; i < word.length;) {
      let end = Math.min(i + 64, word.length);
      if (end < word.length && /[\ud800-\udbff]/.test(word[end - 1]!)) end--;
      const part = word.slice(i, end);
      yield { key: normalized(part), start: offset + i, end: offset + end };
      i = end;
    }
    return;
  }
  const key = normalized(word);
  yield { key, start: offset, end: offset + word.length };
  for (const match of word.matchAll(fragments)) {
    if (match[0].length === word.length) continue;
    const start = offset + match.index;
    yield { key: normalized(match[0]), start, end: start + match[0].length };
  }
}

function* ideographs(word: string, offset: number): Generator<Term> {
  let previous = '';
  let position = offset;
  for (const point of word) {
    const end = position + point.length;
    if (previous) {
      yield { key: normalized(previous + point), start: position - previous.length, end };
    }
    yield { key: normalized(point), start: position, end };
    previous = point;
    position = end;
  }
}

const chunks =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{N}\p{M}_$])+|\p{Extended_Pictographic}/gu;

export function* lexicalTerms(text: string): Generator<Term> {
  for (const match of text.matchAll(chunks)) {
    const word = match[0];
    if (/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(word))
      yield* ideographs(word, match.index);
    else yield* identifiers(word, match.index);
  }
}

export interface QueryTerms {
  terms: Map<string, number>;
  phrase: string;
}

export function queryTerms(query: string) {
  const terms = new Map<string, number>();
  for (const { key } of lexicalTerms(query)) {
    if (terms.size === 64) break;
    if (terms.has(key)) continue;
    let weight = 1;
    if (/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]$/u.test(key)) weight = 0.25;
    else if (/^\d+$/.test(key)) weight = 0.6;
    else if (key.length >= 8) weight = 1.35;
    terms.set(key, weight);
  }
  return { terms, phrase: query.trim() };
}
