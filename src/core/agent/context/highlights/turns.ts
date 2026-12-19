import type { SessionTurn } from '../../session/session-read';
import { pageEnd } from '../../session/history-page';
import { encodedSize } from '../text-navigation';
import { fitTextPage } from '../result-text';
import type { TurnNavigation } from '../retrieval/turns';
import { bestHighlights, type Highlight } from './sentences';
import type { Voice } from './signals';

function fieldHighlights(turn: SessionTurn, section: Voice, query: string | undefined) {
  const text = turn[section];
  if (!text) return [];
  return bestHighlights(text, section, { limit: 8, query }).map((item) => ({ ...item, section }));
}

function turnHighlights(turn: SessionTurn, request: TurnNavigation) {
  const candidates = [
    ...(request.section === 'reply' ? [] : fieldHighlights(turn, 'user', request.query)),
    ...(request.section === 'user' ? [] : fieldHighlights(turn, 'reply', request.query)),
  ];
  return candidates.sort((a, b) => b.score - a.score || b.start - a.start);
}

function fitQuotes(candidates: (Highlight & { section: Voice })[], budget: number) {
  const quotes = [];
  let remaining = budget;
  for (const item of candidates) {
    const { section, topic, line, start: offset } = item;
    const metadata = { section, topic, offset, line };
    const available = remaining - encodedSize(metadata) - 48;
    if (available < 64) break;
    const text = fitTextPage(item.text, 512, Math.min(available, 480));
    const quote = { ...metadata, text, ...(text.length < item.text.length && { partial: true }) };
    remaining -= encodedSize(quote) + 1;
    quotes.push(quote);
  }
  return quotes.sort((a, b) =>
    a.section === b.section ? a.offset - b.offset : a.section === 'user' ? -1 : 1,
  );
}

export function highlightTurns(
  turns: readonly SessionTurn[],
  request: TurnNavigation,
  budget: number,
) {
  const end = pageEnd(turns, request.before);
  const limit = request.turns ?? 8;
  if (request.turnId)
    throw new Error('Use highlights with optional query, section, status, turns or before.');
  const header = {
    hint: 'Selected historical quotes only. Topics are inferred and may be outdated. Check the original section at offset and later turns.',
  };
  let remaining = budget - encodedSize(header) - 128;
  const items = [];
  let before: string | undefined;
  for (let index = end - 1; index >= 0; index--) {
    const turn = turns[index]!;
    if (request.status && request.status !== turn.status) continue;
    const candidates = turnHighlights(turn, request);
    if (!candidates.length) continue;
    const metadata = { turnId: turn.turnId, status: turn.status, at: turn.at };
    const room = Math.min(
      remaining - encodedSize(metadata) - 64,
      Math.max(768, Math.floor(budget / Math.min(4, limit))),
    );
    if (items.length === limit || room < 320) {
      if (!items.length) throw new Error('Turn metadata exceeds the page budget.');
      before = items.at(-1)!.turnId;
      break;
    }
    const quotes = fitQuotes(candidates, room);
    const item = { ...metadata, quotes };
    remaining -= encodedSize(item) + 1;
    items.push(item);
  }
  return { ...header, items: items.reverse(), ...(before && { before }) };
}
