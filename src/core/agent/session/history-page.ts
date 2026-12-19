import { fitTextPage } from '../context/result-text';
import type { SessionTurn } from './session-read';

export function encodedBytes(value: unknown) {
  return Buffer.byteLength(JSON.stringify(value));
}

export function textBoundary(text: string, end: number) {
  return end < text.length && /[\uDC00-\uDFFF]/.test(text[end]!) ? end - 1 : end;
}

export function pageEnd(turns: readonly SessionTurn[], before?: string) {
  if (!before) return turns.length;
  const index = turns.findIndex((turn) => turn.turnId === before);
  if (index < 0) throw new Error(`Turn ${before} is not in the current branch of this session.`);
  return index;
}

function excerpt(text: string, room: number) {
  if (!text || room <= 0) return '';
  return fitTextPage(text.slice(0, room + 1), room, room + 2);
}

function fitTurn(turn: SessionTurn, budget: number) {
  const fitted: SessionTurn = {
    turnId: turn.turnId,
    at: turn.at,
    status: turn.status,
    user: '',
    reply: turn.reply === null ? null : '',
    truncated: true,
  };
  let remaining = budget - encodedBytes(fitted);
  if (remaining < 32) throw new Error('Turn identifiers leave no room for the requested text.');
  if (turn.error) {
    const error = excerpt(turn.error, Math.floor(remaining / 5));
    if (error) {
      fitted.error = error;
      remaining = budget - encodedBytes(fitted);
    }
  }
  const metadataLimit = Math.floor(remaining / 4);
  let metadataBytes = 0;
  for (const name of ['files', 'references', 'sessions'] as const) {
    const values = turn[name];
    if (!values) continue;
    const kept: string[] = [];
    for (const value of values) {
      const cost = encodedBytes(value) + (kept.length ? 1 : name.length + 6);
      if (metadataBytes + cost > metadataLimit) break;
      kept.push(value);
      metadataBytes += cost;
    }
    if (kept.length) fitted[name] = kept;
  }
  remaining = budget - encodedBytes(fitted);
  const replySize = turn.reply ? encodedBytes(turn.reply) - 2 : 0;
  const userBudget = Math.max(Math.floor(remaining / 3), remaining - replySize);
  fitted.user = excerpt(turn.user, userBudget);
  if (turn.reply) fitted.reply = excerpt(turn.reply, remaining - (encodedBytes(fitted.user) - 2));
  return fitted;
}

export function fitTurnPage(
  sessionId: string,
  title: string,
  page: { turns: SessionTurn[]; before?: string },
  budget: number,
) {
  const heading = excerpt(title, Math.floor(budget / 8));
  const result: {
    sessionId: string;
    title: string;
    turns: SessionTurn[];
    before?: string;
    titleTruncated?: true;
  } = {
    sessionId,
    title: heading,
    turns: [],
    ...(heading !== title && { titleTruncated: true }),
  };
  let remaining = budget - encodedBytes(result);
  for (let index = page.turns.length - 1; index >= 0; index--) {
    const turn = page.turns[index]!;
    const before = index ? turn.turnId : page.before;
    const cursor = before ? encodedBytes({ before }) - 1 : 0;
    const room = remaining - cursor - (result.turns.length ? 1 : 0);
    const size = encodedBytes(turn);
    if (size > room && result.turns.length) break;
    const fitted = size > room ? fitTurn(turn, room) : turn;
    if (result.turns.length) remaining--;
    remaining -= encodedBytes(fitted);
    result.turns.unshift(fitted);
    if (before) result.before = before;
    else delete result.before;
    if (size > room) break;
  }
  return result;
}

type SessionItem = { sessionId: string; title: string; updatedAt: string; running: boolean };

export function fitSessionList(
  items: SessionItem[],
  limit: number,
  budget: number,
  paged: boolean,
) {
  if (!paged && items.length <= limit && encodedBytes(items) <= budget) return items;
  const sessions: SessionItem[] = [];
  let remaining = budget - encodedBytes({ sessions });
  let next: { sessionId: string; updatedAt: string } | undefined;
  for (const [index, item] of items.entries()) {
    if (index === limit) break;
    const cursor =
      index + 1 < items.length
        ? { sessionId: item.sessionId, updatedAt: item.updatedAt }
        : undefined;
    const room =
      remaining - (cursor ? encodedBytes({ next: cursor }) - 1 : 0) - (sessions.length ? 1 : 0);
    const size = encodedBytes(item);
    if (size > room) {
      if (sessions.length) break;
      const shortened = { ...item, title: '', titleTruncated: true };
      const available = room - encodedBytes(shortened);
      if (available < 8)
        throw new Error('Session identifiers exceed the available response budget.');
      shortened.title = excerpt(item.title, available);
      sessions.push(shortened);
      next = cursor;
      break;
    }
    remaining -= size + (sessions.length ? 1 : 0);
    sessions.push(item);
    next = cursor;
  }
  return { sessions, next };
}
