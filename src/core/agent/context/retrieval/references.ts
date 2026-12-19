import type { SessionTurn } from '../../session/session-read';
import type { TurnNavigation } from './turns';
import { encodedSize, shortLabel } from '../text-navigation';
import { includesQuery } from '../inspection/page';
import { pageEnd } from '../../session/history-page';

const categories = ['files', 'references', 'sessions'] as const;
type Category = (typeof categories)[number];

interface Ref {
  kind: Category;
  name: string;
  first: string;
  last: string;
  mentions: number;
}

function referenceIndex(turns: readonly SessionTurn[], request: TurnNavigation) {
  const references = new Map<string, Ref>();
  const end = pageEnd(turns, request.before);
  const rows = [];
  for (let index = 0; index < turns.length; index++) {
    const turn = turns[index]!;
    if (request.status && request.status !== turn.status) continue;
    const seen = new Set<string>();
    const mentions: Ref[] = [];
    for (const kind of categories) {
      for (const name of turn[kind] ?? []) {
        if (!includesQuery(request.query, name)) continue;
        const key = JSON.stringify([kind, name]);
        if (seen.has(key)) continue;
        seen.add(key);
        const ref = references.get(key) ?? {
          kind,
          name,
          first: turn.turnId,
          last: turn.turnId,
          mentions: 0,
        };
        ref.mentions++;
        ref.last = turn.turnId;
        references.set(key, ref);
        mentions.push(ref);
      }
    }
    if (mentions.length && index < end) rows.push({ turn, mentions });
  }
  return { rows, unique: references.size };
}

export function referenceTurns(
  turns: readonly SessionTurn[],
  request: TurnNavigation,
  budget: number,
) {
  if (request.turnId || request.section)
    throw new Error('Use references with optional query, status, turns or before.');
  const { rows, unique } = referenceIndex(turns, request);
  const header = {
    unique,
    hint: 'User references by recorded name, grouped at last mention. Equal names may refer to different resources. Check original turns.',
  };
  const items = [];
  const limit = request.turns ?? 10;
  let remaining = budget - encodedSize(header) - 128;
  let before: string | undefined;
  for (const { turn, mentions } of rows.reverse()) {
    const current = mentions.filter((ref) => ref.last === turn.turnId);
    if (!current.length) continue;
    const { turnId, status, at } = turn;
    const metadata = { turnId, status, at };
    const cost = encodedSize(metadata) + 80;
    if (items.length >= limit || remaining < cost + 384) {
      if (!items.length) throw new Error('Turn metadata exceeds the available budget.');
      before = items.at(-1)!.turnId;
      break;
    }
    remaining -= cost;
    const references = [];
    let allowance = Math.min(remaining, Math.max(768, Math.floor(budget / 3)));
    for (const ref of current) {
      const name = shortLabel(ref.name, 224);
      const row = {
        kind: ref.kind,
        name,
        mentions: ref.mentions,
        ...(ref.first !== turnId && { firstTurnId: ref.first }),
        ...(name !== ref.name && { shortened: true }),
      };
      const bytes = encodedSize(row) + 1;
      if (bytes > allowance) break;
      allowance -= bytes;
      remaining -= bytes;
      references.push(row);
    }
    const omitted = current.length - references.length;
    items.push({ ...metadata, references, ...(omitted && { omitted }) });
  }
  return { ...header, items: items.reverse(), ...(before && { before }) };
}
