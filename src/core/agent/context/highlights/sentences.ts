import { sourceLines } from '../text-navigation';
import { sentenceSignal, type Topic, type Voice } from './signals';

export interface Highlight {
  start: number;
  end: number;
  line: number;
  topic: Topic;
  score: number;
  text: string;
}

function* sentences(line: string) {
  let start = 0;
  let code = false;
  for (let index = 0; index < line.length; index++) {
    const unit = line[index]!;
    if (unit === '\x60') code = !code;
    if (code) continue;
    if (
      unit !== '。' &&
      unit !== '！' &&
      unit !== '？' &&
      unit !== '；' &&
      !('.!?;'.includes(unit) && /\s/.test(line[index + 1] ?? ''))
    )
      continue;
    if (unit === '.' && /^\s*\d{1,3}$/.test(line.slice(start, index))) continue;
    const end = index + 1;
    yield { start, end };
    start = end;
  }
  if (start < line.length) yield { start, end: line.length };
}

export function* sentenceHighlights(text: string, voice: Voice): Generator<Highlight> {
  let fence: string | undefined;
  for (const row of sourceLines(text)) {
    const body = row.body;
    const marker = /^\s{0,3}(\x60{3,}|~{3,})/.exec(body)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && body.trim() === marker) fence = undefined;
      continue;
    }
    if (marker) {
      fence = marker;
      continue;
    }
    if (!body || /^(?:\s*>| {4}|\t|\s*\||\s*<(?:\/?[a-z]+\b|!--))/i.test(body)) continue;
    for (const part of sentences(body)) {
      if (part.end - part.start > 2048) continue;
      const raw = body.slice(part.start, part.end);
      const sentence = raw.trim();
      if (sentence.length < 3) continue;
      const signal = sentenceSignal(sentence, voice);
      if (!signal) continue;
      const start = row.start + part.start + raw.length - raw.trimStart().length;
      yield { ...signal, line: row.number, start, end: start + sentence.length, text: sentence };
    }
  }
}

export function bestHighlights(
  text: string,
  voice: Voice,
  options: { query?: string; start?: number; end?: number; limit: number },
) {
  const term = options.query?.normalize('NFKC').toLowerCase();
  const buckets = new Map<Topic, Map<string, Highlight>>();
  for (const candidate of sentenceHighlights(text, voice)) {
    if (candidate.start < (options.start ?? 0) || candidate.end > (options.end ?? text.length))
      continue;
    const key = candidate.text.normalize('NFKC').toLowerCase();
    if (term && !key.includes(term)) continue;
    let bucket = buckets.get(candidate.topic);
    if (!bucket) {
      bucket = new Map();
      buckets.set(candidate.topic, bucket);
    }
    bucket.delete(key);
    bucket.set(key, candidate);
    if (bucket.size > options.limit * 2) bucket.delete(bucket.keys().next().value!);
  }
  const result = [];
  for (const bucket of buckets.values()) {
    const candidates = [...bucket.values()].sort((a, b) => b.score - a.score || b.start - a.start);
    for (const [index, item] of candidates.entries())
      result.push({ ...item, score: item.score - Math.min(5, index * 2) });
  }
  return result.sort((a, b) => b.score - a.score || b.start - a.start).slice(0, options.limit);
}
