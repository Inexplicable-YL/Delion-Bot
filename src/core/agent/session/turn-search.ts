import { encodedBytes, pageEnd, textBoundary } from './history-page';
import type { SessionTurn } from './session-read';

type Section = 'user' | 'reply';

type ConversationQuery = {
  query: string;
  section?: Section;
  turns?: number;
  before?: string;
};

type TurnMatch = {
  turnId: string;
  at: string;
  status: SessionTurn['status'];
  matches: {
    section: Section;
    offset: number;
    length: number;
    excerpt: string;
    excerptOffset: number;
    nextMatchOffset?: number;
  }[];
};

export function findTurnMatch(text: string, section: Section, query: string, start = 0) {
  const offset = text.indexOf(query, start);
  if (offset < 0) return;
  const excerptOffset = textBoundary(text, Math.max(0, offset - 120));
  const end = textBoundary(text, Math.min(text.length, offset + query.length + 180));
  const next = text.indexOf(query, offset + query.length);
  return {
    section,
    offset,
    length: text.length,
    excerpt: text.slice(excerptOffset, end),
    excerptOffset,
    ...(next >= 0 && { nextMatchOffset: next }),
  };
}

export function searchTurns(
  turns: readonly SessionTurn[],
  request: ConversationQuery,
  budget: number,
) {
  const { before, query, section } = request;
  const end = pageEnd(turns, before);
  const results: TurnMatch[] = [];
  const sections: Section[] = section ? [section] : ['user', 'reply'];
  let remaining = Math.min(16_384, budget) - encodedBytes({ results });
  for (let index = end - 1; index >= 0; index--) {
    const turn = turns[index]!;
    const matches: TurnMatch['matches'] = [];
    for (const field of sections) {
      const text = turn[field];
      if (!text) continue;
      const match = findTurnMatch(text, field, query);
      if (match) matches.push(match);
    }
    if (!matches.length) continue;
    const result = { turnId: turn.turnId, at: turn.at, status: turn.status, matches };
    const room = remaining - (index ? encodedBytes({ before: turn.turnId }) - 1 : 0);
    let size = encodedBytes(result) + 1;
    if (!results.length && size > room) {
      for (const match of matches) {
        match.excerpt = query;
        match.excerptOffset = match.offset;
      }
      size = encodedBytes(result) + 1;
      if (size > room) {
        for (const match of matches) match.excerpt = '';
        size = encodedBytes(result) + 1;
      }
    }
    if (results.length && (size > room || results.length >= (request.turns ?? 10)))
      return { before: results.at(-1)!.turnId, results: results.reverse() };
    results.push(result);
    remaining -= size;
  }
  return { results: results.reverse() };
}
