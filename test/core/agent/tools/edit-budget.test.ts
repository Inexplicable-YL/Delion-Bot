import { expect, it } from 'vitest';
import { exceedsEditBudget } from '../../../../src/core/agent/tools/edit-budget';

it('bounds the combined rewrite without charging for unchanged context around a small edit', () => {
  const context = 'unchanged\r\n'.repeat(5000);
  expect(
    exceedsEditBudget([
      { oldText: context + 'before' + context, newText: context + 'after' + context },
    ]),
  ).toBe(false);
  const rewrite = { oldText: 'before\n'.repeat(750), newText: 'after\n'.repeat(750) };
  expect(exceedsEditBudget([rewrite])).toBe(false);
  expect(exceedsEditBudget([rewrite, rewrite])).toBe(true);
  expect(exceedsEditBudget([{ oldText: 'one', newText: context }])).toBe(true);
});
