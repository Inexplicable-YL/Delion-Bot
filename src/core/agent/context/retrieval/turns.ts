import { referenceTurns } from './references';
import { highlightTurns } from '../highlights/turns';
import type { SessionTurn } from '../../session/session-read';
import { encodedSize, shortLabel } from '../text-navigation';
import { pageEnd } from '../../session/history-page';
import type { SearchDocument } from './ranking';
import { rankedWindow } from './window';

type Section = 'user' | 'reply';
type Mode = 'references' | 'ranked' | 'index' | 'nearby' | 'highlights';

export interface TurnNavigation {
  mode?: Mode;
  before?: string;
  section?: Section;
  turns?: number;
  turnId?: string;
  query?: string;
  offset?: number;
  status?: SessionTurn['status'];
}

type Field = {
  turn: SessionTurn;
  section: Section;
};

function* sections(
  turns: readonly SessionTurn[],
  request: TurnNavigation,
): Generator<SearchDocument<Field>> {
  for (let index = turns.length - 1; index >= 0; index--) {
    const turn = turns[index]!;
    if (request.status && turn.status !== request.status) continue;
    if (request.section !== 'reply' && turn.user)
      yield { value: { turn, section: 'user' }, text: turn.user, weight: 1.15 };
    if (request.section !== 'user' && turn.reply)
      yield { value: { turn, section: 'reply' }, text: turn.reply };
  }
}

function rankedTurns(turns: readonly SessionTurn[], request: TurnNavigation, budget: number) {
  if (!request.query || request.turnId)
    throw new Error('Use ranked mode with query and without turnId.');
  return rankedWindow({
    source: sections(turns, request),
    query: request.query,
    scope: ['turns', request.section, request.status],
    before: request.before,
    limit: request.turns ?? 8,
    budget,
    identity: (item) => item.turn.turnId + '/' + item.section,
    category: (item) => item.section + '/' + item.turn.status,
    metadata: ({ turn, section }) => ({
      turnId: turn.turnId,
      section,
      at: turn.at,
      status: turn.status,
      length: turn[section]?.length,
    }),
  });
}

function turnDescriptor(turn: SessionTurn, section: Section | undefined, labelBytes: number) {
  const { turnId, at, status, user, reply, files, references, sessions } = turn;
  const attachments = (files?.length ?? 0) + (references?.length ?? 0) + (sessions?.length ?? 0);
  return {
    turnId,
    at,
    status,
    ...(section !== 'reply' && {
      user: shortLabel(user, labelBytes),
      userLength: user.length,
    }),
    ...(section !== 'user' && {
      reply: reply === null ? null : shortLabel(reply, labelBytes),
      replyLength: reply?.length ?? 0,
    }),
    ...(attachments && { attachments }),
  };
}

function turnDirectory(turns: readonly SessionTurn[], request: TurnNavigation, budget: number) {
  if (request.turnId) throw new Error('Use nearby to center on a turnId.');
  const end = pageEnd(turns, request.before);
  const limit = request.turns ?? 20;
  const items = [];
  const needle = request.query?.normalize('NFKC').toLowerCase();
  let remaining = budget - 160;
  for (let index = end - 1; index >= 0; index--) {
    const turn = turns[index]!;
    if (request.status && request.status !== turn.status) continue;
    if (needle) {
      const fields = request.section ? [turn[request.section]] : [turn.user, turn.reply];
      if (!fields.some((value) => value?.normalize('NFKC').toLowerCase().includes(needle)))
        continue;
    }
    const item = turnDescriptor(turn, request.section, 160);
    const cost = encodedSize(item) + 1;
    if (cost > remaining || items.length >= limit) {
      if (!items.length) throw new Error('Turn metadata exceeds the page budget.');
      return { before: items.at(-1)!.turnId, items: items.reverse() };
    }
    items.push(item);
    remaining -= cost;
  }
  return { items: items.reverse() };
}

function nearbyTurns(turns: readonly SessionTurn[], request: TurnNavigation, budget: number) {
  if (!request.turnId || request.before || request.query || request.status)
    throw new Error('Use nearby with turnId and optional turns or section only.');
  const index = pageEnd(turns, request.turnId);
  const total = request.turns ?? 5;
  let remaining = budget - 256;
  const selected = new Map<number, ReturnType<typeof turnDescriptor>>();
  const labelSize = Math.min(384, Math.max(72, Math.floor(budget / (total * 3))));
  let older = true;
  let newer = true;
  for (
    let distance = 0;
    distance < turns.length && (older || newer) && selected.size < total;
    distance++
  ) {
    const indices = distance ? [index - distance, index + distance] : [index];
    for (const at of indices) {
      if (selected.size === total) break;
      if ((at < index && !older) || (at > index && !newer)) continue;
      const turn = turns[at];
      const item = turn && turnDescriptor(turn, request.section, labelSize);
      const cost = item ? encodedSize(item) + 1 : Infinity;
      if (!item || cost > remaining) {
        if (at <= index) older = false;
        if (at >= index) newer = false;
        continue;
      }
      selected.set(at, item);
      remaining -= cost;
    }
  }
  if (!selected.size) throw new Error('Turn metadata exceeds the page budget.');
  const indices = [...selected.keys()].sort((a, b) => a - b);
  const previous = turns[indices[0]! - 1];
  const next = turns[indices.at(-1)! + 1];
  return {
    focus: request.turnId,
    items: indices.map((index) => selected.get(index)!),
    ...(previous && { previousTurnId: previous.turnId }),
    ...(next && { nextTurnId: next.turnId }),
  };
}

export function navigateTurns(
  turns: readonly SessionTurn[],
  request: TurnNavigation,
  budget: number,
) {
  if (request.offset !== undefined)
    throw new Error('Use offset only when reading one original section.');
  const available = Math.min(12288, budget);
  switch (request.mode) {
    case 'references':
      return referenceTurns(turns, request, available);
    case 'highlights':
      return highlightTurns(turns, request, available);
    case 'ranked':
      return rankedTurns(turns, request, available);
    case 'index':
      return turnDirectory(turns, request, available);
    case 'nearby':
      return nearbyTurns(turns, request, available);
    default:
      throw new Error('Choose ranked, nearby, highlights, references or index mode.');
  }
}
