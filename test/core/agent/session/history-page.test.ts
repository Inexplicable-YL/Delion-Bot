import { expect, it } from 'vitest';
import { fitSessionList, fitTurnPage } from '../../../../src/core/agent/session/history-page';
import type { SessionTurn } from '../../../../src/core/agent/session/session-read';
import { searchTurns } from '../../../../src/core/agent/session/turn-search';

const wide = ('\u4e2d' + String.fromCodePoint(0x1f30d) + '\n"').repeat(3000);
const turns: SessionTurn[] = Array.from({ length: 8 }, (_, index) => ({
  turnId: 'turn-' + index,
  at: '2026-11-01',
  user: wide,
  reply: wide,
  status: 'completed',
  references: [wide],
  error: wide,
}));

it('advances the cursor by the turns that actually fit, including metadata and JSON escapes', () => {
  let end = turns.length;
  const ids: string[] = [];
  while (end > 0) {
    const page = fitTurnPage('current', wide, { turns: turns.slice(0, end) }, 2048);
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(2048);
    expect(page.turns.length).toBeGreaterThan(0);
    for (const turn of page.turns) {
      expect(turn.truncated).toBe(true);
      expect(turn.user.isWellFormed()).toBe(true);
      expect(turn.reply?.isWellFormed()).toBe(true);
    }
    ids.unshift(...page.turns.map((turn) => turn.turnId));
    end -= page.turns.length;
    expect(page.before).toBe(end ? turns[end]?.turnId : undefined);
  }
  expect(ids).toEqual(turns.map((turn) => turn.turnId));
});

it('retains both original match positions when a pair of excerpts cannot fit', () => {
  const query = wide.slice(100, 300);
  const results = searchTurns(turns, { query }, 2048);
  expect(Buffer.byteLength(JSON.stringify(results))).toBeLessThanOrEqual(2048);
  expect(results.results.at(-1)?.matches).toMatchObject([
    { section: 'user', offset: 0 },
    { section: 'reply', offset: 0 },
  ]);
  expect(results.before).toBe(results.results[0]?.turnId);
});

it('continues after a single oversized title rather than skipping later sessions', () => {
  const items = turns.map((turn) => ({
    sessionId: turn.turnId,
    title: wide,
    updatedAt: turn.at,
    running: false,
  }));
  const page = fitSessionList(items, 10, 2048, false);
  expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(2048);
  expect(page).toMatchObject({
    sessions: [{ sessionId: 'turn-0', titleTruncated: true }],
    next: { sessionId: 'turn-0' },
  });
});
