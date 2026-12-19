import { expect, it } from 'vitest';
import { navigateTurns } from '../../../../src/core/agent/context/retrieval/turns';
import { requestExcerpt } from '../../../../src/core/agent/context/request-evidence';
import { trimSummary } from '../../../../src/core/agent/context/trim-summary';

const noise = 'payload 🍊 "\\\t'.repeat(650);
const correction = '更正，请只改 src/core/agent.ts，不要发布。';
const request = ['source', noise, correction, noise, 'done'].join('\n');

it('keeps a middle correction and an unresolved check within quoted and plain budgets', () => {
  for (const quoted of [true, false]) {
    const excerpt = requestExcerpt([request], 512, quoted);
    expect(excerpt).toContain(correction);
    expect(excerpt.isWellFormed()).toBe(true);
    expect(
      Buffer.byteLength(quoted ? JSON.stringify(excerpt).slice(1, -1) : excerpt),
    ).toBeLessThanOrEqual(512);
  }
  const pending = 'Still need to run the integration tests.';
  const { trim } = trimSummary({
    messages: [],
    previousDetails: {
      trim: { summary: '', request, reply: noise + '\n' + pending + '\n' + noise, activity: '' },
    },
    activity: '',
    overflow: true,
    window: 8192,
  });
  expect(trim.reply).toContain(pending);
});

it('returns historical quotes at exact offsets and pages across turns', () => {
  const user = '~~~\nDo not extract this example.\n~~~\n' + correction;
  const turns = ['a', 'b'].map((turnId) => ({
    turnId,
    at: 'now',
    status: 'completed' as const,
    user,
    reply: 'Blocked on review.',
  }));
  const page = navigateTurns(turns, { mode: 'highlights', turns: 1 }, 4096);
  if (!('hint' in page) || 'unique' in page) throw new Error('Expected highlights');
  const quote = page.items[0]!.quotes.find((item) => item.section === 'user')!;
  expect(user.slice(quote.offset, quote.offset + quote.text.length)).toBe(correction);
  expect(page.items[0]!.quotes).toHaveLength(2);
  expect(navigateTurns(turns, { mode: 'highlights', before: page.before }, 4096)).toMatchObject({
    items: [{ turnId: 'a' }],
  });
});
