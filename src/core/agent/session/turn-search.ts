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

export function textBoundary(text: string, end: number) {
  return end < text.length && /[\uDC00-\uDFFF]/.test(text[end]!) ? end - 1 : end;
}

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

export function searchTurns(turns: readonly SessionTurn[], request: ConversationQuery) {
  const { before, query, section } = request;
  const end = before ? turns.findIndex((turn) => turn.turnId === before) : turns.length;
  if (end < 0) throw new Error('The search cursor is not in the current branch of this session.');
  const results: TurnMatch[] = [];
  const sections: Section[] = section ? [section] : ['user', 'reply'];
  let remaining = 16_384;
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
    const size = Buffer.byteLength(JSON.stringify(result)) + 1;
    if (results.length && (size > remaining || results.length >= (request.turns ?? 10)))
      return { before: results.at(-1)!.turnId, results: results.reverse() };
    results.push(result);
    remaining -= size;
  }
  return { results: results.reverse() };
}
